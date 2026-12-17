# 数据存储：服务器 SQLite

自 `feat/sqlite` 起，板书、题卡（含版本历史）、试卷、图片（插图 / 题图 / 解析图）、识别快照、「上次打开的板书/试卷」都保存在**服务器端的一个 SQLite 文件**里。浏览器只保留离线缓存和待同步队列。

## 1. 文件在哪、怎么备份

| 项 | 说明 |
|---|---|
| 默认位置 | 仓库根目录 `data/weduboard.sqlite`（`data/` 已 gitignore） |
| 改位置 | `server/.env` 里设 `WEDUBOARD_DB_PATH`（绝对路径，或相对仓库根目录的路径） |
| 伴随文件 | WAL 模式下运行时还有 `weduboard.sqlite-wal`、`weduboard.sqlite-shm`，属于同一个数据库 |
| 启动日志 | `数据库：/…/weduboard.sqlite（结构 v2，N 块板书、M 份试卷、K 张图片）` |
| 状态接口 | `GET /api/data/status`（数量、结构版本、文件路径、最近的导入记录） |
| 知识点 | `GET /api/data/knowledge` → `{ points: [{ point, count, boards }] }`（全部板书，按题数排序，最多 300 个） |

**换电脑或日常备份**

1. 在旧电脑打开「设置 → 数据备份与迁移 → 导出全部数据」，把下载或保存的 `WeduBoard-*.backup.json` 文件复制到新电脑。建议另留一份在 U 盘中。
2. 在新电脑同一位置点「导入数据」，选择文件，核对数量后确认导入。刷新后会打开最近修改的新增板书和试卷。
3. 只添加新记录，按 ID 保留本机已有版本，全局知识点按学科和规范化名称合并。换机后请重新配置模型。备份未加密，限 500 MB，包含教学资料、历史、图片、快照、知识图谱、教学护栏与自定义技能，不含模型配置、密钥、任务日志或界面偏好。
4. 只分享一份板书时，从「更多」点「仅导出当前板书」，在另一台电脑用「导入单份板书」打开 `.weduboard.json`。

**管理员备份整个 SQLite 数据库**

- 停掉后端（`Ctrl+C`，会正常关闭数据库并合并 WAL）后复制 `weduboard.sqlite` 一个文件即可；
- 不停机：`sqlite3 data/weduboard.sqlite ".backup data/backup-$(date +%F).sqlite"`（SQLite 在线备份，得到一致的单文件）。

**恢复 SQLite 数据库**：停掉后端，用备份文件替换 `weduboard.sqlite`（同时删掉旧的 `-wal`、`-shm`），再启动。

## 2. 为什么用 `node:sqlite`

- Node 内置模块，**没有原生编译依赖**：macOS（Intel / Apple Silicon）与 Linux 上同一套行为，不需要 Xcode / node-gyp / 预编译二进制下载，离线环境也能 `npm install`；
- 同步 API 与单进程 Fastify 后端很契合，事务边界清晰（`BEGIN IMMEDIATE … COMMIT`）；
- 代价：需要 Node ≥ 22.13（在此版本起无需命令行开关即可使用）。因此根 `package.json` 的 `engines.node` 从 `>=20.12` 提到 `>=22.13`（开发与验证用 Node 24）。Node 会打印一次 `ExperimentalWarning: SQLite is an experimental feature`，不影响使用。
- 备选 `better-sqlite3` 更成熟，但要编译原生模块或下载预编译包，在老师的 Mac 与教室一体机上更容易装不上；如果将来需要，仓库层（`server/src/storage/repo.ts`）只依赖 `prepare/get/all/run/exec` 这几个方法，替换成本很低。

## 3. 表结构与迁移

迁移在 `server/src/storage/sqlite.ts`，版本号记在 `PRAGMA user_version`，**只追加、不修改已发布的迁移**；每个迁移一个事务，失败整体回滚、版本号不前进；数据库版本比程序新时拒绝打开（避免旧程序写坏新数据）。

| 表 | 内容 |
|---|---|
| `boards` | 每块板书一行：完整 JSON（元素、题卡及其版本历史、视口）+ `revision`（每次保存 +1）+ 列表用摘要列 |
| `board_history` (v2) | 较早的保存：每块板书距上次历史超过 5 分钟时，把被覆盖的旧版本存一份，保留最近 30 份；导入覆盖时也存一份。删除板书级联删除 |
| `papers` | 每份试卷一行：完整 JSON + `revision` |
| `assets` | 图片本体 **BLOB**（PNG/JPEG/WebP/GIF，长边已压到 2400）+ MIME、宽高、字节数。按 id 不可变 |
| `snapshots` | 出题时发送的选区快照（单题「换一道」复用），按哈希不可变 |
| `meta` | 小型键值：`lastBoardId`、`lastPaperId` |
| `v9` 清理 | 迁移 v9 会删除早期版本遗留的 `weekly_notes`、`kp_mastery`、`attempts`、`wrong_questions`、`children` 表及 `a_wq_*` 资源 |
| `boards.subject` (v4) | 板书学科（math / physics / chemistry），列表显示用；保存时由板书 JSON 的 `subject` 写入，迁移时按 JSON / 题卡参数回填（与前端 `inferBoardSubject` 同一规则），推不出为 math |
| `knowledge_points` (v3) | 知识点索引：`(board_id, card_id, point)`，由板书 JSON 派生（题卡 `question.knowledgePoints` 规范化后）。每次保存板书整板重建，删除板书级联删除；迁移时从已有板书回填（坏 JSON 跳过）。只用于跨板书的知识点建议（`GET /api/data/knowledge`），正本仍是板书 JSON |
| `imports` (v2) | 浏览器数据导入记录（按导入 id 去重） |

**图片为什么放 BLOB 而不是单独的文件**：一张图通常几十到几百 KB，SQLite 存这种大小的 BLOB 很高效；图片与引用它的板书在同一个事务、同一个文件里，备份 / 迁移只需复制一个文件，不会出现「数据库里有引用、磁盘上没有文件」。

**连接参数**：`journal_mode=WAL`、`synchronous=NORMAL`、`foreign_keys=ON`、`busy_timeout=5000`。

## 4. 接口（`/api/data`）

配置了体验码（`WEDUBOARD_ACCESS_CODES`）时，数据接口与 AI 接口一样要求 `X-Access-Code`；本机开发（未配置）不校验。所有响应 `Cache-Control: no-store`（图片除外：按 id 不可变，允许私有缓存）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/status` | 结构版本、各类数量、文件路径、最近导入 |
| GET | `/boards` | 板书摘要列表 |
| GET | `/boards/full` | 全部板书 JSON（启动挑选、图片引用清理用） |
| GET / PUT / DELETE | `/boards/:id` | PUT 体：`{ doc, baseRevision?, onConflict?: 'reject' \| 'keep-both' }`；返回 `{ revision, updatedAt, conflictCopy? }`；冲突 `409 CONFLICT`（`detail.revision` 为服务器当前版本） |
| GET | `/boards/:id/history`、`/boards/:id/history/:hid` | 历史版本列表 / 内容 |
| GET | `/papers`；GET / PUT / DELETE `/papers/:id` | 同板书 |
| GET / PUT | `/meta/:key` | `{ value }` |
| GET / PUT | `/snapshots/:hash` | `{ data }` |
| GET | `/assets` | 全部图片 id |
| POST | `/assets/exists` | `{ ids }` → 服务器已有的 id |
| GET / PUT / DELETE | `/assets/:id` | PUT 体为图片二进制（`Content-Type: image/*`，查询参数 `w`、`h`、`createdAt`）；GET 返回二进制与 `X-Asset-Width/Height/Created` |
| POST | `/import` | 浏览器数据导入（见第 6 节） |
| DELETE | `/all` | 清空（必须带 `X-Confirm: clear-all`） |

错误统一为 `{ error: { code, message, detail? } }`；数据库写入失败（磁盘满等）返回 `507 STORAGE_ERROR`。

## 5. 浏览器端：保存、冲突、离线

门面 `web/src/persistence/storage.ts`（方法与原 IndexedDB 版一致，调用方几乎无需改动）：

- **写**：先写本机镜像（IndexedDB，尽力而为）→ 放进待同步队列 `outbox`（IndexedDB v4 新增；同一对象的多次改动只保留最后一次）→ 立刻发给服务器。成功即出队。
- **服务器连不上**（网络断开、后端没启动、超时、5xx）：写入照常成功，状态栏显示「服务器未连接 · N 项改动保存在本机，恢复后自动同步」；按 2s→30s 退避重试，浏览器 `online` 事件立即重试；刷新页面后队列仍在。恢复后**按原顺序**补发（图片先于引用它的板书）。
- **读**：队列里有未同步的改动 → 以它为准；否则读服务器（顺手刷新镜像）；连不上 → 读镜像。所以服务器停机时，已经打开过的板书照常可开可写。
- **冲突**：每次保存带上「我上次看到的版本号」。别的窗口 / 设备在此期间保存过（409）→ 自动以「两份都保留」重发：服务器把它那份另存为「…（冲突保留 MM-DD HH:mm）」，当前这份保留原 id，并弹出提示。任何一方都不会被静默覆盖。
- **服务器拒绝**（数据无效，4xx）：这一条丢弃并提示（本机镜像仍有一份），不阻塞后面的改动；体验码失效（401）或服务器存储空间不足（507）则暂停同步、保留队列，状态栏写明原因。
- **最坏情况**：服务器连不上、本机 IndexedDB 也写不进去 → 改动只在内存，状态栏提示「请勿关闭页面」。

试卷的 500ms 自动保存、板书的 700ms 自动保存、切后台立即保存、临时画布另存、演示教程隔离（教程临时板永不写入）都沿用原逻辑，只是落点换成了上面的门面。

## 6. 一次性导入（IndexedDB → SQLite）

`web/src/persistence/migrateLocal.ts`，在每次启动打开板书之前执行：

1. 本机 meta 已有 `serverImport.done` → 跳过（每个浏览器只导入一次）；
2. 服务器连不上 → 推迟到下次启动（照常用本机缓存工作）；
3. 收集这个浏览器里的全部板书、试卷、图片、快照、`lastBoardId`/`lastPaperId`；什么都没有 → 记为完成、不发请求；
4. 先在本机记下导入 id（重试复用）→ 上传服务器还没有的图片 → 一次 `POST /import` 提交其余数据。服务器在**一个事务**里合并：同 id 取 `updatedAt` 较新的一方（被覆盖的旧版本进历史）、元数据只补不覆盖、同一导入 id 重放不重复计入；
5. 全部成功才写本机完成标记，并提示「已把这个浏览器里的旧数据导入服务器数据库：…」。失败则提示原因、**原数据一条不删**，下次启动重试。

导入成功后，IndexedDB 里的原数据**不会删除**——它继续作为离线缓存。需要释放空间时，可在浏览器设置里清除本站数据（服务器上的数据不受影响）。

## 7. 仍留在浏览器 localStorage 的（只属于这台设备的界面偏好）

`wb:tool`、`wb:color`、`wb:size`（当前工具与笔）、`wb:penOnly`（仅笔书写）、`wb:showLinks`（连线显示）、`wb:showAnswers`（备课时默认展开答案）、`wb:genParams`（上次的出题参数）、`wb:reviewRecognition`（识别后先核对）、`wb:privacyAck`（隐私提示已确认）、`wb:tourPrompted`（教程提示已出现过）、`wb:accessCode`（体验码）。它们不含板书内容，不同步到服务器。已取消的 `wb:classroom`（课堂模式）、`wb:drawerSide`（检查器在左/右）在启动时自动删除。

## 8. 验证

`npm run check:sqlite`（临时数据库 + 模拟 IndexedDB，不触碰 `data/`）：迁移（升级保留数据、WAL/外键、失败回滚、拒绝更新版本）、事务（回滚、嵌套 SAVEPOINT）、CRUD 与 BLOB 往返、冲突与「两份都保留」、历史版本、导入（合并规则、幂等、原子性）、HTTP 接口（进程内 inject）、浏览器门面（在线 / 离线排队 / 刷新后补发 / 冲突 / 拒绝）、一次性导入（推迟、失败不丢、成功、只一次、空浏览器）。

**需要人工验证**：真实浏览器里的首次导入提示与大批图片导入耗时；拔网线 / 停后端时的状态栏与恢复后的补发；两个窗口同时编辑同一块板书时的冲突提示；macOS 上 Node 22.13+ 启动与数据文件位置。
