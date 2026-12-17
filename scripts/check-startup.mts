// 启动链与存储异常路径验证（Node + 模拟 IndexedDB，不启动浏览器、不触碰真实用户数据）。
// 用法：npm run check:startup
import assert from 'node:assert/strict';
import { createFakeIndexedDB, seedV1 } from './lib/fake-idb.mjs';

const idb = createFakeIndexedDB();
(globalThis as Record<string, unknown>).indexedDB = idb;
const DB = new URL('../web/src/persistence/db.ts', import.meta.url).href;
const STARTUP = new URL('../web/src/persistence/startup.ts', import.meta.url).href;

const board = (id: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({
  schema: 1, id, title: `板书 ${id}`, elements: [{ id: `${id}_e` }], cards: [], viewport: { x: 0, y: 0, zoom: 1 }, createdAt: 1, updatedAt, ...extra,
});
const settle = async (p: Promise<unknown>, ms: number) => {
  const t0 = Date.now();
  const r = await Promise.race([
    p.then((v) => ({ ok: true as const, v }), (e: Error & { reason?: string }) => ({ ok: false as const, e })),
    new Promise<{ hung: true }>((r) => setTimeout(() => r({ hung: true }), ms)),
  ]);
  return { ...r, ms: Date.now() - t0 };
};
let n = 0;
const ok = (name: string) => console.log(`✔ ${++n}. ${name}`);

// ---------- 1. v1→v3 升级被旧版标签页（无 versionchange 处理）阻塞 ----------
{
  const old = seedV1(idb, 'weduboard', { boards: [board('b_old', 10)], meta: { lastBoardId: 'b_old' } });
  const st = idb._get('weduboard');
  const tabA = await import(`${DB}?tab=A`);
  const a1 = await settle(tabA.db.getMeta('lastBoardId'), 6000);
  assert.ok(!('hung' in a1) && !a1.ok && a1.e.reason === 'blocked', `标签页 A 应收到 blocked 错误：${JSON.stringify(a1)}`);
  ok(`标签页 A：升级被阻塞时 ${a1.ms}ms 内明确报错（blocked），不挂起`);

  // 再次调用复用同一个底层请求，不会再排一个永远等不到的新请求
  const opensBefore = st.opens;
  const a2 = await settle(tabA.db.putBoard(board('b_temp', 99)), 6000);
  assert.ok(!('hung' in a2) && !a2.ok, '阻塞期间写入必须失败而不是挂起');
  assert.equal(st.opens, opensBefore, '阻塞期间不得新增排队的 open 请求');
  ok(`标签页 A：阻塞期间再次访问在 ${a2.ms}ms 内失败，且未新增排队请求`);

  // 另一个标签页（独立模块实例）排在 A 的升级请求之后，收不到 blocked 事件：必须靠超时结束
  const tabB = await import(`${DB}?tab=B`);
  const b1 = await settle(tabB.db.getMeta('lastBoardId'), 6000);
  assert.ok(!('hung' in b1) && !b1.ok && (b1.e.reason === 'timeout' || b1.e.reason === 'blocked'), `标签页 B 必须在超时内失败：${JSON.stringify(b1)}`);
  ok(`标签页 B：排队请求在 ${b1.ms}ms 后以「${b1.e.reason}」失败，不会永远停在 loading`);

  // 启动逻辑：失败 → unavailable，且没有任何写入
  const { loadStartupBoard } = await import(`${STARTUP}?tab=B`);
  const writes0 = st.writes;
  const r = await loadStartupBoard(tabB.db);
  assert.equal(r.kind, 'unavailable');
  assert.equal(st.writes, writes0, '读取失败时不得写库');
  ok('启动读取失败 → 临时画布模式（unavailable），未写入任何数据');

  // 旧标签页关闭后：A 的原请求继续完成升级，重试即可读到原数据
  old.close();
  const a3 = await settle(tabA.db.getMeta('lastBoardId'), 6000);
  assert.ok(!('hung' in a3) && a3.ok && a3.v === 'b_old', `关闭旧标签页后重试应成功：${JSON.stringify(a3)}`);
  const restored = await loadStartupBoard(tabA.db);
  assert.equal(restored.kind, 'restored');
  assert.equal(restored.board.id, 'b_old');
  assert.equal(restored.board.elements.length, 1);
  assert.ok(st.stores.has('papers'), 'v2 应新增 papers 库');
  assert.ok(st.stores.has('assets'), 'v3 应新增 assets（插图）库');
  assert.equal(st.version, 4, "升级到当前版本（v4 只新增 outbox）");
  assert.equal(st.stores.get('boards').data.size, 1, '升级不得增删板书');
  ok('旧标签页关闭后重试：升级到 v3，原板书与 lastBoardId 原样读回，papers、assets 库已新增');

  const b2 = await settle(tabB.db.getMeta('lastBoardId'), 6000);
  assert.ok(!('hung' in b2) && b2.ok && b2.v === 'b_old');
  ok('标签页 B 重试同样成功');
}

// ---------- 1b. 实测路径：「等了很久才加载出来」——占用方过一阵才释放 ----------
{
  const idb2 = createFakeIndexedDB();
  (globalThis as Record<string, unknown>).indexedDB = idb2;
  const old = seedV1(idb2, 'weduboard', { boards: [board('b_old', 10)], meta: { lastBoardId: 'b_old' } });
  const st = idb2._get('weduboard');
  const t0 = Date.now();
  const tabA = await import(`${DB}?tab=late-A`); // 先打开的那个标签页，升级请求被阻塞
  await tabA.db.getMeta('lastBoardId').catch(() => undefined);
  const tabB = await import(`${DB}?tab=late-B`); // 刷新/新开的标签页，请求排在后面
  const S = await import(`${STARTUP}?tab=late-B`);
  const first = await S.loadStartupBoard(tabB.db);
  const firstMs = Date.now() - t0;
  assert.equal(first.kind, 'unavailable');
  assert.equal(first.retryable, true, '被占用/超时应标记为可重试');
  assert.ok(firstMs < 4000, `首屏应在数秒内进入可画的临时画布，实际 ${firstMs}ms`);
  ok(`迟到路径：首屏 ${firstMs}ms 即进入临时画布（修复前此处一直只读等待）`);

  const writes0 = st.writes;
  setTimeout(() => old.close(), 6000); // 6 秒后旧标签页才释放
  const late = await S.waitForReadable(tabB.db, tabB.whenDbOpen, () => false, { pauseMs: 100 });
  const lateMs = Date.now() - t0;
  assert.ok(late && late.kind === 'restored' && late.board.id === 'b_old' && late.board.elements.length === 1);
  assert.ok(lateMs >= 6000, '应在占用方释放后才读到');
  assert.equal(st.writes, writes0, '等待期间与迟到读取都不得写库');
  assert.equal(st.stores.get('meta').data.get('lastBoardId'), 'b_old');
  ok(`迟到路径：占用方释放后（${lateMs}ms）自动读回原板书，等待期间 0 次写入，lastBoardId 未变`);

  const temp = S.normalizeBoard({ id: 't', elements: [], cards: [] });
  assert.equal(S.lateArrival(temp), 'apply');
  assert.equal(S.lateArrival({ ...temp, elements: [{ id: 'x' }] }), 'prompt');
  assert.equal(S.lateArrival({ ...temp, tutorial: true }), 'prompt');
  ok('迟到时：临时画布为空 → 自动打开原板书；已写内容或在教程中 → 只提示，不自动替换画面');

  let stop = false;
  const idb3 = createFakeIndexedDB();
  (globalThis as Record<string, unknown>).indexedDB = idb3;
  seedV1(idb3, 'weduboard', { boards: [board('b_x', 1)], meta: {} });
  const tabC = await import(`${DB}?tab=late-C`);
  const pending = S.waitForReadable(tabC.db, tabC.whenDbOpen, () => stop, { pauseMs: 50 });
  setTimeout(() => { stop = true; idb3._get('weduboard').conns.forEach((c: { close(): void }) => c.close()); }, 300);
  assert.equal(await pending, null);
  ok('组件卸载或老师已手动切换后，迟到的读取结果被丢弃，不会覆盖当前画面');
  (globalThis as Record<string, unknown>).indexedDB = idb;
}

// ---------- 2. 启动挑选逻辑（脏数据 / 指针丢失 / 空库） ----------
const { loadStartupBoard, rescueTempBoard, normalizeBoard } = await import(STARTUP);
type Rec = Record<string, unknown>;
function memDb(boards: Rec[], meta: Rec = {}) {
  const B = new Map(boards.map((b) => [b.id as string, structuredClone(b)]));
  const M = new Map(Object.entries(meta));
  const log: string[] = [];
  return {
    B, M, log,
    getMeta: async (k: string) => M.get(k),
    setMeta: async (k: string, v: unknown) => { log.push(`meta:${k}`); M.set(k, v); },
    getBoard: async (id: string) => B.get(id),
    allBoards: async () => [...B.values()],
    putBoard: async (b: Rec) => { log.push(`put:${b.id}`); B.set(b.id as string, b); },
  };
}
{
  const m = memDb([{ id: 'b_bad', elements: 'oops' }, board('b_a', 5), board('b_b', 7)], { lastBoardId: 'b_bad' });
  const r = await loadStartupBoard(m);
  assert.equal(r.kind, 'restored'); assert.equal(r.board.id, 'b_b'); assert.ok(r.note);
  assert.deepEqual(m.log, []); assert.equal(m.B.get('b_bad').elements, 'oops');
  ok('lastBoardId 指向损坏记录 → 打开最近的有效板书并提示，损坏记录与指针都不改动');
}
{
  const m = memDb([board('b_a', 5), null as unknown as Rec, { id: 3 }, board('b_b', 9)].filter(Boolean) as Rec[], {});
  const r = await loadStartupBoard(m);
  assert.equal(r.kind, 'restored'); assert.equal(r.board.id, 'b_b'); assert.deepEqual(m.log, []);
  ok('lastBoardId 丢失 → 打开最近的有效板书，不新建空板顶掉原数据');
}
{
  const m = memDb([board('b_a', 5)], { lastBoardId: 'b_gone' });
  const r = await loadStartupBoard(m);
  assert.equal(r.kind, 'restored'); assert.equal(r.board.id, 'b_a'); assert.deepEqual(m.log, []);
  ok('lastBoardId 指向已删除板书 → 回退到已有板书');
}
{
  const m = memDb([{ id: 'x', elements: null }], {});
  const r = await loadStartupBoard(m);
  assert.equal(r.kind, 'unavailable'); assert.equal(r.retryable, false); assert.deepEqual(m.log, []);
  ok('只有无法解析的记录 → unavailable，不新建、不改指针');
}
{
  const m = memDb([], {});
  const r = await loadStartupBoard(m);
  assert.equal(r.kind, 'fresh'); assert.deepEqual(m.log, [`put:${r.board.id}`, 'meta:lastBoardId']);
  ok('本机无板书 → 新建一块并设为上次板书');
}
{
  const m = memDb([], {});
  m.getMeta = async () => { throw new Error('boom'); };
  const r = await loadStartupBoard(m);
  assert.equal(r.kind, 'unavailable'); assert.deepEqual(m.log, []);
  ok('读取抛错 → unavailable，不写入');
}
{
  const v = normalizeBoard({ id: 'b', elements: [], viewport: { x: 0, y: 0, zoom: 0 }, tutorial: true });
  assert.equal(v.viewport.zoom, 1); assert.equal(v.tutorial, undefined); assert.deepEqual(v.cards, []);
  ok('normalizeBoard：非法缩放、缺失题卡、残留教程标记都被修正');
}
// ---------- 3. 临时画布另存 ----------
{
  const m = memDb([board('b_old', 10)], { lastBoardId: 'b_old' });
  assert.equal(await rescueTempBoard(m, normalizeBoard({ id: 't', elements: [], cards: [] })), null);
  assert.deepEqual(m.log, []);
  const saved = await rescueTempBoard(m, normalizeBoard({ id: 'b_old', elements: [{ id: 'e' }], cards: [] }));
  assert.ok(saved && saved.id !== 'b_old');
  assert.equal(m.M.get('lastBoardId'), 'b_old');
  assert.equal((m.B.get('b_old') as Rec).title, '板书 b_old');
  ok('临时画布内容另存为新 id，不覆盖同 id 原记录，不改 lastBoardId；空白临时画布不写入');
}
console.log(`\n全部 ${n} 项通过`);
process.exit(0);
