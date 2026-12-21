#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
视频智能补帧 - 光流插帧核心程序

使用 OpenCV Farneback 稠密光流做双向运动估计，按目标时间轴生成中间帧，
并通过 FFmpeg 将补帧后的帧编码为视频（音频由 Node 后端合并）。

用法：
  python interpolate.py \
      --input <输入视频> \
      --output <输出视频(无声)> \
      --source-fps <原帧率> \
      --target-fps <目标帧率> \
      --progress <进度JSON文件路径> \
      [--ffmpeg ffmpeg] \
      [--preset veryfast] [--crf 20]
"""

import argparse
import json
import os
import subprocess
import sys
import time

import cv2
import numpy as np

# 目标时间轴容差：位置非常接近整数帧时直接复用原帧，避免不必要的光流计算
ALPHA_EPS = 1e-3

# 运行时后端（cuda/cpu），由 init_flow_backend 设置，写进进度文件供前端实时显示
_RUNTIME = {"backend": None}


def write_progress(path, status, progress, processed, total, error=None):
    """原子写入进度文件，避免 Node 轮询时读到半截 JSON。"""
    if not path:
        return
    data = {
        "status": status,
        "progress": int(round(progress)),
        "processedFrames": int(processed),
        "totalFrames": int(total),
        "error": error,
    }
    if _RUNTIME["backend"]:
        data["backend"] = _RUNTIME["backend"]
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)


# Farneback 参数（CPU 与 GPU 版保持一致，保证结果接近）
_FLOW_PARAMS = {
    "pyr_scale": 0.5,
    "levels": 3,
    "winsize": 15,
    "iterations": 3,
    "poly_n": 5,
    "poly_sigma": 1.2,
    "flags": 0,
}


def init_flow_backend():
    """
    运行时检测 CUDA 是否可用，返回 (calc_fn, backend_name)。
    - 有 CUDA 设备：用 cv2.cuda.FarnebackOpticalFlow，内部完成 GpuMat 上传/下载。
    - 无 CUDA 设备或初始化失败：回退 CPU 版 cv2.calcOpticalFlowFarneback。
    GPU 版某次调用异常时会自动回退到 CPU，避免整段任务失败。
    """
    gpu_calc = None
    try:
        cuda = getattr(cv2, "cuda", None)
        if cuda is not None and cuda.getCudaEnabledDeviceCount() > 0:
            gpu_calc = cuda.FarnebackOpticalFlow_create(
                numLevels=_FLOW_PARAMS["levels"],
                pyrScale=_FLOW_PARAMS["pyr_scale"],
                fastPyramids=False,
                winSize=_FLOW_PARAMS["winsize"],
                numIters=_FLOW_PARAMS["iterations"],
                polyN=_FLOW_PARAMS["poly_n"],
                polySigma=_FLOW_PARAMS["poly_sigma"],
                flags=_FLOW_PARAMS["flags"],
            )
            # cv2.cuda 的 calc() 需要第三个占位 GpuMat 参数，实际结果由返回值给出
            flow_placeholder = cuda.GpuMat()
    except Exception:  # noqa: BLE001 CUDA 不可用时静默回退
        gpu_calc = None

    def calc_cpu(gray_a, gray_b):
        return cv2.calcOpticalFlowFarneback(
            gray_a, gray_b, None,
            pyr_scale=_FLOW_PARAMS["pyr_scale"],
            levels=_FLOW_PARAMS["levels"],
            winsize=_FLOW_PARAMS["winsize"],
            iterations=_FLOW_PARAMS["iterations"],
            poly_n=_FLOW_PARAMS["poly_n"],
            poly_sigma=_FLOW_PARAMS["poly_sigma"],
            flags=_FLOW_PARAMS["flags"],
        )

    if gpu_calc is None:
        return calc_cpu, "cpu"

    state = {"use_gpu": True}

    def calc_auto(gray_a, gray_b):
        if state["use_gpu"]:
            try:
                ga = cv2.cuda.GpuMat()
                gb = cv2.cuda.GpuMat()
                ga.upload(gray_a)
                gb.upload(gray_b)
                flow = gpu_calc.calc(ga, gb, flow_placeholder)
                return flow.download()
            except Exception:  # noqa: BLE001 单次 GPU 失败则永久回退 CPU
                state["use_gpu"] = False
        return calc_cpu(gray_a, gray_b)

    return calc_auto, "cuda"


def build_remap(flow, grid_x, grid_y, alpha):
    """
    根据光流构造反向采样坐标图。

    flow 表示“源帧 -> 目标帧”的运动向量；
    在中间时刻 alpha 处，目标像素应回到 源坐标 = 当前坐标 - alpha * flow。
    """
    map_x = grid_x - alpha * flow[..., 0]
    map_y = grid_y - alpha * flow[..., 1]
    return map_x, map_y


def interpolate_frames(frame_a, frame_b, flow_ab, flow_ba, grid_x, grid_y, alpha):
    """
    生成 frame_a(t=0) 与 frame_b(t=1) 之间 t=alpha 的中间帧。

    采用双向反向采样 + 加权融合：
      - 用 flow_ab（A->B）把 A 反向采样到 t=alpha；
      - 用 flow_ba（B->A）把 B 反向采样到 t=alpha；
      - 按 (1-alpha)/alpha 加权融合，减少直接线性混合造成的重影。
    """
    map_a_x, map_a_y = build_remap(flow_ab, grid_x, grid_y, alpha)
    map_b_x, map_b_y = build_remap(flow_ba, grid_x, grid_y, 1.0 - alpha)

    warped_a = cv2.remap(frame_a, map_a_x, map_a_y, cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_REPLICATE)
    warped_b = cv2.remap(frame_b, map_b_x, map_b_y, cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_REPLICATE)

    out = ((1.0 - alpha) * warped_a.astype(np.float32)
           + alpha * warped_b.astype(np.float32))
    return np.clip(out, 0, 255).astype(np.uint8)


def open_ffmpeg(ffmpeg_bin, width, height, fps, output):
    """启动 FFmpeg 子进程，通过 stdin 接收 BGR24 原始帧。"""
    cmd = [
        ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo",
        "-pix_fmt", "bgr24",
        "-s", f"{width}x{height}",
        "-r", f"{fps:.6f}",
        "-i", "pipe:0",
        "-an",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "20",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        output,
    ]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE,
                            stderr=subprocess.PIPE)


def run(args):
    started = time.time()
    cap = cv2.VideoCapture(args.input)
    if not cap.isOpened():
        raise RuntimeError("无法打开输入视频，文件可能损坏或编码不受支持")

    src_fps = args.source_fps or cap.get(cv2.CAP_PROP_FPS)
    if not src_fps or src_fps <= 0:
        raise RuntimeError("无法获取有效的原始帧率")
    if args.target_fps <= 0:
        raise RuntimeError("目标帧率必须大于 0")

    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total_src = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 0
    if width <= 0 or height <= 0:
        raise RuntimeError("无法获取有效的视频分辨率")

    duration = total_src / src_fps if total_src > 0 else 0
    if duration <= 0:
        raise RuntimeError("无法获取有效的视频时长")

    # 目标时间轴：输出帧时刻 t = k / target_fps，覆盖 [0, duration)
    total_out = int(np.ceil(duration * args.target_fps))
    total_out = max(total_out, 1)

    calc_flow, backend = init_flow_backend()
    _RUNTIME["backend"] = backend
    print(json.dumps({"event": "backend", "backend": backend}), flush=True)
    write_progress(args.progress, "processing", 0, 0, total_out)

    ffmpeg = open_ffmpeg(args.ffmpeg, width, height, args.target_fps, args.output)
    grid_x, grid_y = None, None

    # 滑动窗口：始终维护 frame_a(源帧 i) 与 frame_b(源帧 i+1)
    ok, frame_a = cap.read()
    if not ok:
        cap.release()
        raise RuntimeError("视频没有可读取的帧")
    index_a = 0
    last_frame = frame_a
    ok, frame_b = cap.read()
    if not ok:
        frame_b = None  # 仅有一帧的视频

    flow_cache = {"index": -1, "flow_ab": None, "flow_ba": None}
    processed = 0
    interpolated = 0

    try:
        for k in range(total_out):
            t_out = k / args.target_fps
            src_pos = t_out * src_fps
            i0 = int(np.floor(src_pos))
            alpha = src_pos - i0

            # 按需推进滑动窗口，保证 frame_a 对应源帧 i0
            while index_a < i0:
                if frame_b is None:
                    frame_a = last_frame
                    index_a = i0
                    break
                frame_a = frame_b
                index_a += 1
                ok, nxt = cap.read()
                if ok:
                    frame_b = nxt
                    last_frame = nxt
                else:
                    frame_b = None
                flow_cache["index"] = -1

            # 落在原帧上 / 无后继帧 / 超出源帧范围：直接复用 frame_a
            if i0 >= total_src - 1 or frame_b is None or alpha < ALPHA_EPS:
                out_frame = frame_a
            else:
                if grid_x is None:
                    grid_x, grid_y = np.meshgrid(
                        np.arange(width, dtype=np.float32),
                        np.arange(height, dtype=np.float32),
                    )
                if flow_cache["index"] != index_a:
                    gray_a = cv2.cvtColor(frame_a, cv2.COLOR_BGR2GRAY)
                    gray_b = cv2.cvtColor(frame_b, cv2.COLOR_BGR2GRAY)
                    flow_cache["flow_ab"] = calc_flow(gray_a, gray_b)
                    flow_cache["flow_ba"] = calc_flow(gray_b, gray_a)
                    flow_cache["index"] = index_a
                out_frame = interpolate_frames(
                    frame_a, frame_b,
                    flow_cache["flow_ab"], flow_cache["flow_ba"],
                    grid_x, grid_y, alpha,
                )
                interpolated += 1

            ffmpeg.stdin.write(out_frame.tobytes())
            processed += 1

            if processed % 2 == 0 or processed == total_out:
                write_progress(args.progress, "processing",
                               processed / total_out * 100, processed, total_out)

        ffmpeg.stdin.close()
        stderr = ffmpeg.stderr.read().decode("utf-8", errors="ignore").strip()
        ret = ffmpeg.wait()
        if ret != 0:
            raise RuntimeError(f"FFmpeg 编码失败（退出码 {ret}）：{stderr[:500]}")
    finally:
        cap.release()
        try:
            if ffmpeg.stdin and not ffmpeg.stdin.closed:
                ffmpeg.stdin.close()
        except Exception:
            pass
        if ffmpeg.poll() is None:
            ffmpeg.kill()
            ffmpeg.wait()

    elapsed = time.time() - started
    write_progress(args.progress, "completed", 100, processed, total_out)
    print(json.dumps({
        "success": True,
        "output": args.output,
        "sourceFrames": total_src,
        "totalFrames": total_out,
        "interpolatedFrames": interpolated,
        "backend": backend,
        "elapsedSeconds": round(elapsed, 2),
    }, ensure_ascii=False))


def parse_args():
    parser = argparse.ArgumentParser(description="视频光流补帧")
    parser.add_argument("--input", required=True, help="输入视频路径")
    parser.add_argument("--output", required=True, help="输出视频路径（无声）")
    parser.add_argument("--source-fps", type=float, default=0, help="原始帧率")
    parser.add_argument("--target-fps", type=float, required=True, help="目标帧率")
    parser.add_argument("--progress", default="", help="进度 JSON 文件路径")
    parser.add_argument("--ffmpeg", default="ffmpeg", help="FFmpeg 可执行程序")
    return parser.parse_args()


def main():
    args = parse_args()
    try:
        run(args)
    except Exception as exc:  # noqa: BLE001 统一转为明确错误
        write_progress(args.progress, "failed", 0, 0, 0, str(exc))
        print(json.dumps({"success": False, "error": str(exc)}, ensure_ascii=False),
              file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
