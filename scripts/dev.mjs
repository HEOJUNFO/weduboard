// 同时启动后端（8787）与前端 Vite 开发服务器（5173）。Ctrl+C 一并退出。
import { spawn } from 'node:child_process';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const procs = [
  spawn(npm, ['run', 'dev', '-w', 'server'], { stdio: 'inherit' }),
  spawn(npm, ['run', 'dev', '-w', 'web'], { stdio: 'inherit' }),
];

let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  for (const p of procs) if (!p.killed) p.kill('SIGTERM');
  process.exit(code);
}
for (const p of procs) p.on('exit', (code) => shutdown(code ?? 0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
