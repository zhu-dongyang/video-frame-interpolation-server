'use strict';

const { spawn } = require('child_process');

/** 启动 Python 补帧子进程，返回 Promise。 */
function runInterpolation({ pythonBin, scriptPath, ffmpegBin, input, output, sourceFps, targetFps, progressPath }) {
  return new Promise((resolve, reject) => {
    const args = [
      scriptPath,
      '--input', input,
      '--output', output,
      '--source-fps', String(sourceFps),
      '--target-fps', String(targetFps),
      '--progress', progressPath,
      '--ffmpeg', ffmpegBin,
    ];
    const child = spawn(pythonBin, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => reject(new Error(`无法启动 Python：${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) {
        try {
          resolve(JSON.parse(stdout.trim().split('\n').pop()));
        } catch (_) {
          resolve({ success: true });
        }
        return;
      }
      let message = stderr.trim().split('\n').pop() || `Python 进程退出码 ${code}`;
      try {
        const parsed = JSON.parse(message);
        if (parsed.error) message = parsed.error;
      } catch (_) { /* 保持原始信息 */ }
      reject(new Error(message));
    });
  });
}

module.exports = { runInterpolation };
