'use strict';

const fs = require('fs');
const path = require('path');

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) { /* 忽略清理失败 */ }
}

function readProgressFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (_) {
    return null;
  }
}

/** 删除某任务关联的所有文件（无声中间视频、进度文件、最终结果）。 */
function removeTaskFiles(task) {
  if (!task) return;
  safeUnlink(task.progressPath);
  safeUnlink(task.silentPath);
  safeUnlink(task.outputPath);
}

/** 扫描目录，删除超过 TTL 的过期文件，跳过 .gitkeep 与仍在处理中的文件。 */
function cleanupExpired(dir, ttlMs, now, isActive) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (name === '.gitkeep') continue;
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      if (isActive && isActive(full)) continue;
      if (now - stat.mtimeMs > ttlMs) safeUnlink(full);
    } catch (_) { /* 忽略单个文件 */ }
  }
}

function cleanupAll(dirs, ttlMs, isActive) {
  const now = Date.now();
  for (const dir of dirs) cleanupExpired(dir, ttlMs, now, isActive);
}

/** 启动定时清理器，返回 timer。 */
function startSweeper(dirs, ttlMs, isActive, intervalMs = 60 * 1000) {
  const timer = setInterval(() => cleanupAll(dirs, ttlMs, isActive), intervalMs);
  timer.unref();
  return timer;
}

/** 下载完成后延迟清理（给浏览器保存到磁盘留出时间）。 */
function scheduleCleanup(task, delayMs, onDone) {
  const timer = setTimeout(() => {
    removeTaskFiles(task);
    if (onDone) onDone(task);
  }, delayMs);
  timer.unref();
  return timer;
}

module.exports = {
  safeUnlink, readProgressFile, removeTaskFiles,
  cleanupAll, startSweeper, scheduleCleanup,
};
