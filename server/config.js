'use strict';

const path = require('path');
const { resolvePythonBin } = require('./utils/pythonDetector');

const root = path.resolve(__dirname, '..');

// 启动时自动探测 Python：优先带 CUDA 的，否则退回 CPU 版
const detectedPython = resolvePythonBin();

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

module.exports = {
  port: positiveNumber(process.env.PORT, 3001),
  maxFileSizeMB: positiveNumber(process.env.MAX_FILE_SIZE_MB, 100),
  maxDurationSec: positiveNumber(process.env.MAX_DURATION_SEC, 60),
  // 分辨率上限按长边/短边判断，横屏竖屏通用；兼容旧变量名 MAX_WIDTH / MAX_HEIGHT
  maxLongEdge: positiveNumber(process.env.MAX_LONG_EDGE || process.env.MAX_WIDTH, 1920),
  maxShortEdge: positiveNumber(process.env.MAX_SHORT_EDGE || process.env.MAX_HEIGHT, 1080),
  fileTtlMs: positiveNumber(process.env.FILE_TTL_MINUTES, 30) * 60 * 1000,
  pythonBin: detectedPython.bin,
  pythonBackend: detectedPython.reason, // 'cuda' | 'cpu' | 'fallback'
  pythonCudaDevices: detectedPython.cuda,
  ffmpegBin: process.env.FFMPEG_BIN || 'ffmpeg',
  uploadsDir: path.join(root, 'server-data', 'uploads'),
  outputsDir: path.join(root, 'server-data', 'outputs'),
  tempDir: path.join(root, 'server-data', 'temp'),
  pythonScript: path.join(root, 'python', 'interpolate.py'),
};
