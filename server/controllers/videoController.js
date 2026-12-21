'use strict';

const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const config = require('../config');
const videoService = require('../services/videoService');
const ffmpegService = require('../services/ffmpegService');
const interpolationService = require('../services/interpolationService');
const taskManager = require('../utils/taskManager');
const fileCleanup = require('../utils/fileCleanup');

const ALLOWED_TARGETS = [30, 48, 50, 60];

function fail(res, status, message) {
  return res.status(status).json({ success: false, error: message });
}

/** POST /api/video/upload */
async function upload(req, res) {
  if (!req.file) return fail(res, 400, '未收到视频文件');

  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!['.mp4', '.mov', '.webm'].includes(ext)) {
    fileCleanup.safeUnlink(req.file.path);
    return fail(res, 400, '不支持的视频格式，仅支持 MP4 / MOV / WebM');
  }

  try {
    const info = await videoService.probeVideo(req.file.path, 'ffprobe');
    const check = videoService.validateVideo(info, config);
    if (check.error) {
      fileCleanup.safeUnlink(req.file.path);
      return fail(res, 400, check.error);
    }

    const videoId = uuidv4();
    const finalPath = path.join(config.uploadsDir, `${videoId}${ext}`);
    fs.renameSync(req.file.path, finalPath);

    taskManager.createVideo(videoId, {
      videoId,
      filePath: finalPath,
      originalName: req.file.originalname,
      info,
      createdAt: Date.now(),
    });

    return res.json({
      success: true,
      videoId,
      videoInfo: {
        duration: info.duration,
        fps: info.fps,
        width: info.width,
        height: info.height,
        size: info.size,
        hasAudio: info.hasAudio,
      },
    });
  } catch (err) {
    fileCleanup.safeUnlink(req.file.path);
    return fail(res, 400, `视频解析失败：${err.message}`);
  }
}

/** 后台执行补帧任务（不阻塞 HTTP 响应）。 */
async function processTask(task, video, targetFps) {
  const progressPath = path.join(config.tempDir, `${task.taskId}.progress.json`);
  const silentPath = path.join(config.tempDir, `${task.taskId}_silent.mp4`);
  const outputPath = path.join(config.outputsDir, `${task.taskId}.mp4`);

  taskManager.updateTask(task.taskId, {
    status: 'processing', progressPath, silentPath, outputPath,
  });

  try {
    const result = await interpolationService.runInterpolation({
      pythonBin: config.pythonBin,
      scriptPath: config.pythonScript,
      ffmpegBin: config.ffmpegBin,
      input: video.filePath,
      output: silentPath,
      sourceFps: video.info.fps,
      targetFps,
      progressPath,
    });
    await ffmpegService.mergeAudio({
      silentPath,
      originalPath: video.filePath,
      outputPath,
      hasAudio: video.info.hasAudio,
      ffmpegBin: config.ffmpegBin,
    });
    taskManager.updateTask(task.taskId, {
      status: 'completed',
      progress: 100,
      error: null,
      backend: (result && result.backend) || task.backend || null,
    });
  } catch (err) {
    taskManager.updateTask(task.taskId, { status: 'failed', error: err.message });
    fileCleanup.safeUnlink(silentPath);
    fileCleanup.safeUnlink(outputPath);
  }
}

/** POST /api/video/interpolate */
function interpolate(req, res) {
  const { videoId, targetFps } = req.body || {};
  const video = taskManager.getVideo(videoId);
  if (!video) return fail(res, 404, '视频不存在或已过期，请重新上传');

  const fps = Number(targetFps);
  if (!ALLOWED_TARGETS.includes(fps)) return fail(res, 400, '不支持的目标帧率');
  if (fps <= video.info.fps + 0.01) {
    return fail(res, 400, '目标帧率必须高于原始帧率');
  }
  if (taskManager.findActiveTaskByVideo(videoId)) {
    return fail(res, 409, '该视频已有处理中的任务，请等待完成');
  }

  const task = {
    taskId: uuidv4(),
    videoId,
    status: 'waiting',
    progress: 0,
    processedFrames: 0,
    totalFrames: 0,
    progressPath: null,
    silentPath: null,
    outputPath: null,
    error: null,
    backend: null,
    createdAt: Date.now(),
  };
  taskManager.createTask(task);

  setImmediate(() => { processTask(task, video, fps); });
  return res.json({ success: true, taskId: task.taskId, status: 'waiting' });
}

/** GET /api/video/progress/:taskId */
function progress(req, res) {
  const task = taskManager.getTask(req.params.taskId);
  if (!task) return fail(res, 404, '任务不存在');

  if (task.status === 'waiting' || task.status === 'processing') {
    const report = fileCleanup.readProgressFile(task.progressPath);
    if (report) {
      const patch = {
        progress: report.progress,
        processedFrames: report.processedFrames,
        totalFrames: report.totalFrames,
      };
      if (report.backend) patch.backend = report.backend;
      if (report.status === 'processing') patch.status = 'processing';
      if (report.status === 'failed') {
        patch.status = 'failed';
        patch.error = report.error;
      }
      taskManager.updateTask(task.taskId, patch);
    }
  }

  const current = taskManager.getTask(req.params.taskId);
  return res.json({
    success: true,
    taskId: current.taskId,
    status: current.status,
    progress: current.progress,
    processedFrames: current.processedFrames,
    totalFrames: current.totalFrames,
    ...(current.backend ? { backend: current.backend } : {}),
    ...(current.error ? { error: current.error } : {}),
  });
}

/** GET /api/video/result/:taskId */
function result(req, res) {
  const task = taskManager.getTask(req.params.taskId);
  if (!task) return fail(res, 404, '任务不存在');
  if (task.status === 'failed') return fail(res, 500, task.error || '处理失败');
  if (task.status !== 'completed') {
    return res.json({ success: true, status: task.status, progress: task.progress });
  }
  return res.json({
    success: true,
    status: 'completed',
    downloadUrl: `/api/video/download/${task.taskId}`,
    fileName: `interpolated_${task.taskId}.mp4`,
  });
}

/** GET /api/video/download/:taskId */
function download(req, res) {
  const task = taskManager.getTask(req.params.taskId);
  if (!task || task.status !== 'completed' || !task.outputPath || !fs.existsSync(task.outputPath)) {
    return fail(res, 404, '文件不存在或已过期');
  }
  res.download(task.outputPath, `interpolated_${task.taskId}.mp4`, (err) => {
    if (!err) {
      fileCleanup.scheduleCleanup(task, config.fileTtlMs, () => {
        taskManager.deleteTask(task.taskId);
      });
    }
  });
}

/** DELETE /api/video/:videoId */
function remove(req, res) {
  const videoId = req.params.videoId;
  const video = taskManager.getVideo(videoId);
  if (!video) return fail(res, 404, '视频不存在或已过期');

  for (const task of taskManager.listTasks()) {
    if (task.videoId === videoId) {
      fileCleanup.removeTaskFiles(task);
      taskManager.deleteTask(task.taskId);
    }
  }
  fileCleanup.safeUnlink(video.filePath);
  taskManager.deleteVideo(videoId);
  return res.json({ success: true });
}

module.exports = { upload, interpolate, progress, result, download, remove };
