'use strict';

/** 无数据库，任务与视频元数据保存在内存中，文件落在 server-data 目录。 */
const videos = new Map();
const tasks = new Map();

function createVideo(videoId, meta) {
  videos.set(videoId, meta);
  return meta;
}

function getVideo(videoId) {
  return videos.get(videoId) || null;
}

function deleteVideo(videoId) {
  videos.delete(videoId);
}

function createTask(task) {
  tasks.set(task.taskId, task);
  return task;
}

function getTask(taskId) {
  return tasks.get(taskId) || null;
}

function updateTask(taskId, patch) {
  const task = tasks.get(taskId);
  if (!task) return null;
  Object.assign(task, patch);
  return task;
}

function deleteTask(taskId) {
  tasks.delete(taskId);
}

function listTasks() {
  return Array.from(tasks.values());
}

/** 同一视频若有等待/处理中的任务，拒绝重复提交。 */
function findActiveTaskByVideo(videoId) {
  for (const task of tasks.values()) {
    if (task.videoId === videoId && (task.status === 'waiting' || task.status === 'processing')) {
      return task;
    }
  }
  return null;
}

module.exports = {
  createVideo, getVideo, deleteVideo,
  createTask, getTask, updateTask, deleteTask, listTasks,
  findActiveTaskByVideo,
};
