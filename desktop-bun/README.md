# WeduBoard Desktop (Electrobun)

WeduBoard 的轻量桌面端外壳，基于 [Electrobun 2.0](https://github.com/blackboardsh/electrobun) + 系统原生 WebView，内嵌 Fastify 本地服务端，零 Electron 体积开销，支持双屏投屏、全局抓题、本地文件夹选择与原生菜单集成。

## 开发与打包

在仓库根目录执行：

```bash
# 开发模式（Vite 热更新 + Electrobun 桌面窗口）
npm run dev:bun

# 构建开发包
npm run build:bun

# 构建稳定发行包
npm run dist:bun
```

或在 `desktop-bun/` 目录通过 Hutch 运行：

```bash
hutch run install
hutch run dev
hutch run build
```

## 说明

- 主进程入口：`src/bun/index.ts`
- WebView 预加载桥接：`src/bun/preload.ts`
- 应用配置：`electrobun.config.ts`
- 桌面端启动时会生成随机 `desktopToken`，通过请求头保护内嵌本地服务接口。
- **应用内增量热更新**：正式安装包通过 Electrobun `Updater` 对接 `https://dl.weduboard.com/releases`（可通过 `WEDUBOARD_RELEASE_BASE_URL` 覆盖），启动后自动静默检查更新，优先下载极小的 `.patch` 差分补丁，更新替换不触碰用户的本机 SQLite 数据目录。
