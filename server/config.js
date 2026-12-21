'use strict';

const path = require('path');

const root = path.resolve(__dirname, '..');

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

module.exports = {
  port: positiveNumber(process.env.PORT, 3001),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  maxFileSizeMB: positiveNumber(process.env.MAX_FILE_SIZE_MB, 100),
  maxDurationSec: positiveNumber(process.env.MAX_DURATION_SEC, 60),
  // 分辨率上限按长边/短边判断，横屏竖屏通用；兼容旧变量名 MAX_WIDTH / MAX_HEIGHT
  maxLongEdge: positiveNumber(process.env.MAX_LONG_EDGE || process.env.MAX_WIDTH, 1920),
  maxShortEdge: positiveNumber(process.env.MAX_SHORT_EDGE || process.env.MAX_HEIGHT, 1080),
  fileTtlMs: positiveNumber(process.env.FILE_TTL_MINUTES, 30) * 60 * 1000,
  pythonBin: process.env.PYTHON_BIN || 'python',
  ffmpegBin: process.env.FFMPEG_BIN || 'ffmpeg',
  uploadsDir: path.join(root, 'server-data', 'uploads'),
  outputsDir: path.join(root, 'server-data', 'outputs'),
  tempDir: path.join(root, 'server-data', 'temp'),
  pythonScript: path.join(root, 'python', 'interpolate.py'),
};
