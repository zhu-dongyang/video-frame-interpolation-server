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

// 不做跨域限制：允许任意来源访问
app.use(cors());

app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

app.use('/api/video', videoRoutes);

// 客户端在上传途中断开连接（取消、刷新、切网络、代理超时）不是服务端故障。
// 此时响应已无法送达，静默处理即可，避免把无意义堆栈刷进错误日志。
// multer 2.x 在 aborted/closed 时会自动清理已写入的部分文件。
function isClientAbort(err) {
  if (!err) return false;
  return (
    err.message === 'Request aborted' ||
    err.message === 'Request closed' ||
    err.code === 'ECONNRESET' ||
    err.code === 'ECONNABORTED'
  );
}

// 统一错误处理
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      success: false,
      error: `文件大小超过 ${config.maxFileSizeMB}MB 限制`,
    });
  }
  if (isClientAbort(err) || res.headersSent) {
    return;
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
  const backendLabel = config.pythonBackend === 'cuda' ? 'GPU (CUDA)' : 'CPU';
  console.log(`[python] 自动选用 ${config.pythonBin}（${backendLabel}${config.pythonCudaDevices ? `，${config.pythonCudaDevices} 个 CUDA 设备` : ''}）`);
});
