'use strict';

const express = require('express');
const cors = require('cors');
const fs = require('fs');

const config = require('./config');
const videoRoutes = require('./routes/video');
const taskManager = require('./utils/taskManager');
const fileCleanup = require('./utils/fileCleanup');

// 确保临时目录存在
for (const dir of [config.uploadsDir, config.outputsDir, config.tempDir]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const app = express();

const allowedOrigins = config.corsOrigin.split(',').map((s) => s.trim()).filter(Boolean);

// 局域网 IP 来源（如 http://172.20.10.3:5173）在开发中无需逐一配置即可访问
function isLanOrigin(origin) {
  try {
    const { hostname } = new URL(origin);
    return /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(hostname);
  } catch (_) {
    return false;
  }
}

app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin) || isLanOrigin(origin)) {
      return cb(null, true);
    }
    return cb(new Error('该来源不允许跨域访问'));
  },
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
}));

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

app.use('/api/video', videoRoutes);

// 统一错误处理
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      success: false,
      error: `文件大小超过 ${config.maxFileSizeMB}MB 限制`,
    });
  }
  console.error('[error]', err);
  return res.status(500).json({ success: false, error: err.message || '服务器内部错误' });
});

// 启动清理：跳过仍在处理中的任务所关联的文件
function isActiveFile(filePath) {
  return taskManager.listTasks().some((task) => {
    if (task.status !== 'waiting' && task.status !== 'processing') return false;
    return [task.progressPath, task.silentPath, task.outputPath].includes(filePath);
  });
}

const managedDirs = [config.uploadsDir, config.tempDir, config.outputsDir];
fileCleanup.cleanupAll(managedDirs, config.fileTtlMs, isActiveFile);
fileCleanup.startSweeper(managedDirs, config.fileTtlMs, isActiveFile);

app.listen(config.port, () => {
  console.log(`视频补帧后端已启动：http://localhost:${config.port}`);
});
