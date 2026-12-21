'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// 探测脚本：能 import cv2 才打印标记，CUDA 设备数随标记输出
const PROBE_SCRIPT = [
  'import cv2',
  'try:',
  '    n = cv2.cuda.getCudaEnabledDeviceCount()',
  'except Exception:',
  '    n = 0',
  'print("VFI_CUDA_%d" % n)',
].join('\n');

function pushCandidate(list, bin) {
  if (bin && !list.includes(bin)) list.push(bin);
}

/** 扫描目录下每个子目录中的 python 可执行文件（用于 WorkBuddy 版本目录 / Windows 安装目录）。 */
function scanVersionDirs(root, list, exeName) {
  try {
    if (!fs.existsSync(root)) return;
    for (const name of fs.readdirSync(root)) {
      const full = path.join(root, name, exeName);
      try {
        if (fs.statSync(full).isFile()) pushCandidate(list, full);
      } catch (_) { /* 子目录里没有该可执行文件 */ }
    }
  } catch (_) { /* 目录不可读 */ }
}

/** 收集候选 Python 解释器，显式 PYTHON_BIN 优先。 */
function collectCandidates() {
  const list = [];
  const isWin = process.platform === 'win32';
  const exe = isWin ? 'python.exe' : 'python';

  // 1. 显式指定（最高优先，若同时有 GPU 候选仍会被 CUDA 优先规则覆盖）
  pushCandidate(list, process.env.PYTHON_BIN);

  // 2. PATH 中的解释器
  pushCandidate(list, 'python');
  pushCandidate(list, 'python3');

  // 3. WorkBuddy 内置 Python（~/.workbuddy/binaries/python/versions/*/）
  scanVersionDirs(path.join(os.homedir(), '.workbuddy', 'binaries', 'python', 'versions'), list, exe);

  // 4. 系统常见安装路径
  if (isWin) {
    const local = process.env.LOCALAPPDATA;
    if (local) scanVersionDirs(path.join(local, 'Programs', 'Python'), list, 'python.exe');
    for (const d of ['C:\\Python313', 'C:\\Python312', 'C:\\Python311', 'C:\\Python310']) {
      pushCandidate(list, path.join(d, 'python.exe'));
    }
  } else {
    pushCandidate(list, '/usr/bin/python3');
    pushCandidate(list, '/usr/local/bin/python3');
  }

  return list;
}

/** 探测单个解释器：返回是否可用（能 import cv2）及 CUDA 设备数。 */
function probe(bin) {
  try {
    const out = execFileSync(bin, ['-c', PROBE_SCRIPT], {
      encoding: 'utf-8',
      timeout: 8000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = /VFI_CUDA_(\d+)/.exec(out);
    if (match) return { bin, ok: true, cuda: parseInt(match[1], 10) };
  } catch (_) { /* 不存在 / 无 cv2 / 超时 */ }
  return { bin, ok: false, cuda: 0 };
}

/**
 * 自动选择 Python 解释器：优先 CUDA 设备数 > 0 的，其次能 import cv2 的 CPU 版，
 * 最后兜底到显式 PYTHON_BIN 或 PATH 中的 python。结果在进程内缓存。
 */
let cached = null;
function resolvePythonBin() {
  if (cached) return cached;
  const candidates = collectCandidates();
  let bestCpu = null;
  for (const bin of candidates) {
    const result = probe(bin);
    if (!result.ok) continue;
    if (result.cuda > 0) {
      cached = { bin, cuda: result.cuda, reason: 'cuda' };
      return cached;
    }
    if (!bestCpu) bestCpu = bin;
  }
  if (bestCpu) {
    cached = { bin: bestCpu, cuda: 0, reason: 'cpu' };
    return cached;
  }
  const fallback = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  cached = { bin: fallback, cuda: 0, reason: 'fallback' };
  return cached;
}

module.exports = { resolvePythonBin, collectCandidates, probe };
