'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');

const execFileAsync = promisify(execFile);

function parseRate(rate) {
  if (!rate || rate === '0/0') return 0;
  const parts = String(rate).split('/').map(Number);
  if (parts.length === 1) return parts[0];
  return parts[1] ? parts[0] / parts[1] : 0;
}

/** 用 ffprobe 读取视频信息。 */
async function probeVideo(filePath, ffmpegBin = 'ffprobe') {
  const { stdout } = await execFileAsync(
    ffmpegBin,
    [
      '-v', 'error',
      '-show_entries',
      'stream=codec_type,width,height,avg_frame_rate,r_frame_rate,codec_name:format=duration',
      '-of', 'json', filePath,
    ],
    { maxBuffer: 10 * 1024 * 1024, timeout: 30000 },
  );
  const data = JSON.parse(stdout);
  const streams = data.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) throw new Error('未检测到视频流');

  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const fps = parseRate(videoStream.avg_frame_rate) || parseRate(videoStream.r_frame_rate);
  if (!fps || fps <= 0) throw new Error('视频没有有效的帧率');

  const stat = fs.statSync(filePath);
  return {
    duration: Number(data.format && data.format.duration) || 0,
    fps: Math.round(fps * 1000) / 1000,
    width: Number(videoStream.width) || 0,
    height: Number(videoStream.height) || 0,
    size: stat.size,
    codec: videoStream.codec_name || '',
    hasAudio: Boolean(audioStream),
  };
}

/** 按需求文档first-version限制校验视频。 */
function validateVideo(info, config) {
  if (!info.duration || info.duration <= 0) return { error: '无法读取视频时长' };
  if (info.duration > config.maxDurationSec) {
    return { error: `视频时长超过 ${config.maxDurationSec} 秒限制` };
  }
  // 按长边/短边判断，横屏与竖屏通用（如 1920×1080 与 1080×1920 均允许）
  const longEdge = Math.max(info.width, info.height);
  const shortEdge = Math.min(info.width, info.height);
  if (longEdge > config.maxLongEdge || shortEdge > config.maxShortEdge) {
    return { error: `视频分辨率超过长边 ${config.maxLongEdge} / 短边 ${config.maxShortEdge} 限制` };
  }
  if (info.size > config.maxFileSizeMB * 1024 * 1024) {
    return { error: `文件大小超过 ${config.maxFileSizeMB}MB 限制` };
  }
  return { error: null };
}

module.exports = { probeVideo, validateVideo, parseRate };
