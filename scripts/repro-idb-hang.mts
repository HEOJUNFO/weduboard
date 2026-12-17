// 复现脚本：在指定版本的 db.ts 上模拟「旧版标签页未关闭 → v1→v2 升级被阻塞」。
// 用法：git show c04b4ae:web/src/persistence/db.ts > /tmp/db-old.ts && npx tsx scripts/repro-idb-hang.mts /tmp/db-old.ts
//      npx tsx scripts/repro-idb-hang.mts "$PWD/web/src/persistence/db.ts"   # 修复后：不再挂起
// 在修复前的 db.ts 上复现：旧 v1 连接未关闭 → 第一个请求 blocked；之后的请求永远挂起
import { createFakeIndexedDB, seedV1 } from './lib/fake-idb.mjs';
const idb = createFakeIndexedDB();
(globalThis as any).indexedDB = idb;
const board = { schema: 1, id: 'b_old', title: '老师原板书', elements: [{ id: 'e1' }], cards: [], viewport: { x: 0, y: 0, zoom: 1 }, createdAt: 1, updatedAt: 2 };
seedV1(idb, 'weduboard', { boards: [board], meta: { lastBoardId: 'b_old' } });
const settle = (p: Promise<unknown>, ms = 6000) => Promise.race([p.then((v) => `resolved ${JSON.stringify(v)}`, (e) => `rejected: ${e.message}`), new Promise((r) => setTimeout(() => r(`仍未完成（${ms}ms，等同于永远停在 loading）`), ms))]);
const tab1 = await import(process.argv[2] + '?tab=1');
console.log('标签页 A 启动 getMeta:', await settle(tab1.db.getMeta('lastBoardId')));
const tab2 = await import(process.argv[2] + '?tab=2');
console.log('标签页 B 启动 getMeta:', await settle(tab2.db.getMeta('lastBoardId')));
console.log('标签页 A 之后再保存 putBoard:', await settle(tab1.db.putBoard({ ...board, id: 'b_new' })));
process.exit(0);
