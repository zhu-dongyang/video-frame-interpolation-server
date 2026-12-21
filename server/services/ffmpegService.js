'use strict';

const { spawn } = require('child_process');
const fs = require('fs');

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg 执行失败（退出码 ${code}）：${stderr.slice(-500)}`));
    });
  });
}

/**
 * 合并原视频音频到补帧后的无声视频。
 * 原视频无音频时直接复制无声视频作为结果。
 */
async function mergeAudio({ silentPath, originalPath, outputPath, hasAudio, ffmpegBin }) {
  if (!hasAudio) {
    fs.copyFileSync(silentPath, outputPath);
    return;
  }
  await run(ffmpegBin, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', silentPath,
    '-i', originalPath,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '128k',
    '-shortest',
    '-movflags', '+faststart',
    outputPath,
  ]);
}

module.exports = { mergeAudio };
