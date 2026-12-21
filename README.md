# 在线视频智能补帧工具 · 后端

Node.js + Express 服务，负责视频上传、FFprobe 信息识别、补帧任务管理、进度查询、结果下载与临时文件清理。实际插帧由 `python/interpolate.py` 完成，音频由 FFmpeg 合并。

## 配套仓库

本项目独立成一个 GitHub 仓库，本 README 即仓库首页。需与前端仓库配合使用：

- **前端**：`https://github.com/YOUR_NAME/video-frame-interpolation-web`

> 上传前把 `YOUR_NAME` 替换为你的 GitHub 用户名或组织名。前端负责上传交互、帧率选择、进度展示与结果预览，本服务提供全部 `/api` 接口，已允许任意来源跨域访问。

## 技术栈

- Node.js 20+ / Express 4
- multer 2.x（文件上传）
- Python 3 + OpenCV（headless，可选 CUDA 版）+ NumPy
- FFmpeg / FFprobe
- 光流计算：CUDA GPU 优先，无 GPU 自动回退 CPU
- 无数据库，任务元数据存内存，文件落在 `server-data/`
- 部署目标：Render（Docker）

## 目录结构

```text
video-frame-interpolation-server/
├── server/
│   ├── index.js                       # 入口：中间件、CORS、清理器、启动
│   ├── config.js                      # 环境变量集中读取
│   ├── routes/video.js                # 路由 + multer 上传配置
│   ├── controllers/videoController.js # 上传/补帧/进度/结果/下载/删除
│   ├── services/
│   │   ├── videoService.js            # FFprobe 解析与视频校验
│   │   ├── ffmpegService.js           # 音频合并
│   │   └── interpolationService.js    # 启动 Python 子进程
│   └── utils/
│       ├── taskManager.js             # 内存中的任务与视频元数据
│       └── fileCleanup.js             # 到期清理、进度文件读取
├── python/
│   ├── interpolate.py                 # 光流补帧核心
│   └── requirements.txt
├── server-data/
│   ├── uploads/                       # 上传的原视频
│   ├── outputs/                       # 最终结果
│   └── temp/                          # 中间帧视频、进度 JSON
├── Dockerfile
├── .env.example
└── package.json
```

## 本地运行

依赖：Node.js 20+、Python 3、FFmpeg/FFprobe（需在 PATH 中）。

```bash
cp .env.example .env
python -m pip install -r python/requirements.txt
npm install
npm run dev        # 开发模式，代码变更自动重启
# 或 npm start
```

默认 `http://localhost:3001`，可用 `/api/health` 检查状态。Python 解释器会自动探测（见「GPU 加速」），`ffmpeg`、`ffprobe` 需在 PATH 中或显式设置 `FFMPEG_BIN`。注意本项目不自动加载 `.env`，如需用该文件请在启动命令加 `--env-file=.env`（Node 20+）。

## 环境变量

见 `.env.example`。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | 3001 | 服务端口 |
| `MAX_FILE_SIZE_MB` | 100 | 上传大小上限 |
| `MAX_DURATION_SEC` | 60 | 视频时长上限（秒） |
| `MAX_LONG_EDGE` / `MAX_SHORT_EDGE` | 1920 / 1080 | 分辨率长边/短边上限，横屏与竖屏通用（1920×1080 与 1080×1920 均允许）；兼容旧变量名 `MAX_WIDTH` / `MAX_HEIGHT` |
| `FILE_TTL_MINUTES` | 30 | 结果保留时长，到期自动清理 |
| `PYTHON_BIN` | 自动探测 | Python 可执行程序；不填则启动时自动探测（优先 CUDA），一般由后端自动决定 |
| `FFMPEG_BIN` | `ffmpeg` | FFmpeg 可执行程序 |

不做跨域限制：允许任意来源访问（`app.use(cors())`），前端可部署在任意域名，无需配置白名单。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/video/upload` | 上传视频（multipart/form-data，字段名 `file`），返回 videoId 与视频信息 |
| POST | `/api/video/interpolate` | 创建补帧任务，body `{videoId, targetFps}` |
| GET | `/api/video/progress/:taskId` | 查询进度：状态、百分比、已处理/总帧数、`backend`（cuda/cpu） |
| GET | `/api/video/result/:taskId` | 完成后返回下载地址 |
| GET | `/api/video/download/:taskId` | 下载结果视频 |
| DELETE | `/api/video/:videoId` | 删除原视频及关联任务文件 |
| GET | `/api/health` | 健康检查 |

任务状态：`waiting` → `processing` → `completed` / `failed`。目标帧率仅支持 30 / 48 / 50 / 60，且必须高于原帧率。进度按真实输出帧数计算，前端每秒轮询。进度接口中的 `backend` 字段（`cuda` / `cpu`）标明本次补帧实际使用的运算后端，由 Python 写入进度文件、后端透传，前端据此显示 GPU/CPU 标签。

上传途中客户端断开（取消、刷新、切网络、代理超时）属于正常情况：multer 2.x 会自动清理已写入的部分文件，服务端静默处理该中断、不记录错误堆栈；前端会提示"上传已中断，请重试"，重新选择文件即可。

## 补帧实现

`python/interpolate.py` 的流程：

1. FFprobe 读取帧率、分辨率、时长（`-show_entries` 精简字段 + 30 秒超时防卡死）；按目标时间轴计算输出帧数；
2. 对相邻两帧计算正向与反向 Farneback 稠密光流；**运行时自动检测 CUDA**：有 CUDA 设备用 `cv2.cuda.FarnebackOpticalFlow`（GPU），否则回退 CPU 版；GPU 单次调用异常也会自动回退 CPU。结果 JSON 的 `backend` 字段标明本次实际用 `cuda` 还是 `cpu`；
3. 每个输出时刻 `t` 落在源帧序列的分数位置 `alpha`，用双向光流分别把前后帧反向采样到 `t` 时刻，按 `(1-alpha)/alpha` 加权融合生成中间帧，减轻重影；
4. 光流在同一对源帧的多个中间帧之间复用，逐帧流式写入 FFmpeg，不把整段视频载入内存；
5. 进度写入 JSON 文件供后端轮询；Python 输出无声视频，Node 再用 FFmpeg 合并原音频（无音轨则直接输出）。

传统光流法无法完全消除拖影、重影和物体边缘变形，第一版以稳定基础补帧为目标。

### GPU 加速（可选，运行时自适应）

**两层自适应，无需手动配置：**

1. **Python 解释器自动探测**（`server/utils/pythonDetector.js`）：后端启动时扫描所有候选解释器（PATH 的 `python`/`python3`、`~/.workbuddy/binaries/python/versions/*`、Windows 常见安装路径），逐个检测 `getCudaEnabledDeviceCount()`，**优先选带 CUDA 的 Python**；没有则退回能跑 OpenCV 的 CPU 版。启动日志会打印实际选中的解释器与后端类型。这样即使 PowerShell 的默认 `python` 是 CPU 版，只要系统里另有 CUDA 版 Python 也会自动用上。
2. **光流后端运行时检测**（`interpolate.py`）：检测 `cv2.cuda.getCudaEnabledDeviceCount()`，有 CUDA 设备用 `cv2.cuda.FarnebackOpticalFlow`（GPU），否则回退 CPU 版；GPU 单次调用异常也会自动回退 CPU，不影响任务。

结果 JSON 与进度接口的 `backend` 字段标明本次实际用 `cuda` 还是 `cpu`，前端进度面板据此显示「GPU 加速 / CPU 模式」标签。

**环境说明**：默认 `requirements.txt` 装的是 CPU 版（可移植，Docker/Render 用）。要在有 NVIDIA GPU 的 Windows 机器上启用加速，改装预编译 CUDA 版 OpenCV（自带 CUDA 运行时，无需装 Toolkit）：

```bash
pip install --no-deps --force-reinstall \
  "https://github.com/Breakthrough/opencv-python-cuda/releases/download/4.14.0-dev0/opencv_python_cuda-4.14.0%2B2de54de-cp37-abi3-win_amd64.whl"
python -c "import cv2; print(cv2.cuda.getCudaEnabledDeviceCount())"   # 输出 >0 即生效
```

- 要求：Windows x64、NVIDIA Maxwell 及更新架构（如 GTX 1650）、较新驱动；wheel 约 2GB，abi3 兼容 Python 3.7+。
- 实测（GTX 1650）：1080×1920、3 秒、30→60fps，CPU 约 115 秒 → GPU 约 17 秒（约 6.8 倍）。
- 注意 CPU 版与 CUDA 版共用 `cv2` 目录，二者只装其一；Docker 部署保持 CPU 版即可。

## 局域网 / IP 访问

服务监听 `0.0.0.0`（所有网卡），局域网设备可直接访问 `http://<本机IP>:3001`。前端通过 Vite 代理转发时浏览器侧同源；若前端直连后端 IP，已允许任意来源跨域访问。防火墙需放行 3001 端口。

## 部署（Render）

- 导入本仓库，运行时选择 Docker；
- Dockerfile 已包含 Node.js、Python、FFmpeg、OpenCV 的安装，容器启动即运行 `node server/index.js`；
- 环境变量按 `.env.example` 配置，`PORT` 由 Render 注入，跨域已完全放开无需配置；
- Render 免费实例为临时文件系统，重启、重新部署或实例回收后文件可能丢失，任务元数据（内存）同样不保留，结果依赖到期清理机制。

## 当前限制

- 视频时长 ≤ 60 秒、分辨率长边 ≤ 1920 且短边 ≤ 1080（横屏 1920×1080 与竖屏 1080×1920 均支持）、文件 ≤ 100MB；
- 仅支持 MP4 / MOV / WebM；
- 无数据库，服务重启后进行中的任务与元数据不保留。
