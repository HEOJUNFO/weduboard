// Vite 管理 WebView 热更新，Electrobun 负责桌面主进程和内嵌的 Fastify。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createTcpServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const host = '127.0.0.1';
const web = fileURLToPath(new URL('../web', import.meta.url));
const desktop = fileURLToPath(new URL('../desktop-bun', import.meta.url));

// 为 Vite 代理和每次重启的内嵌后端约定同一个端口，不占用普通开发服务器的 8787。
const socket = createTcpServer().listen(0, host);
await once(socket, 'listening');
const apiPort = String(socket.address().port);
await new Promise((resolve) => socket.close(resolve));
process.env.WEDUBOARD_API_PORT = apiPort;

const vite = await createServer({ root: web, clearScreen: false, server: { host, port: 5174 } });
await vite.listen();
const devUrl = vite.resolvedUrls.local[0];
console.log(`[dev:bun] WebView ${devUrl} → API ${host}:${apiPort}`);

const child = spawn('npx', ['--yes', 'electrobun@2.0.8', 'dev', '--watch'], {
  cwd: desktop,
  env: { ...process.env, WEDUBOARD_DEV_URL: devUrl },
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

try {
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 0;
} finally {
  await vite.close();
}
