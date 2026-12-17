// SQLite 存储验证：仓库层（迁移、事务、CRUD、冲突、历史、资源 BLOB、导入）+ HTTP 数据接口（Fastify inject，不监听端口）
// + 前端存储门面（在线/离线/补发/冲突）+ 浏览器 IndexedDB → SQLite 一次性导入。
// 全部使用临时数据库文件与模拟 IndexedDB；不触碰 data/ 下的真实数据，不联网、不调用模型。
// 用法：npm run check:sqlite
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeIndexedDB } from './lib/fake-idb.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'wb-sqlite-'));
process.env.WEDUBOARD_DB_PATH = join(tmp, 'never-used.sqlite'); // 服务端 config 读取；本检查只用显式传入的路径
process.env.WEDUBOARD_ACCESS_CODES = '';
process.env.LOG_LEVEL = 'silent';
(globalThis as Record<string, unknown>).indexedDB = createFakeIndexedDB();
// 浏览器环境的几个全局量（存储门面只在有 window 时挂定时器 / 事件）
try {
  localStorage;
} catch {
  (globalThis as Record<string, unknown>).localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
}

const srv = (p: string) => new URL(`../server/src/${p}`, import.meta.url).href;
const web = (p: string) => new URL(`../web/src/${p}`, import.meta.url).href;
let n = 0;
const ok = (name: string) => console.log(`✔ ${++n}. ${name}`);

const { openDatabase, migrate, schemaVersion, SCHEMA_VERSION, MIGRATIONS } = await import(srv('storage/sqlite.ts'));
const { Repo } = await import(srv('storage/repo.ts'));
const { DatabaseSync } = await import('node:sqlite');

const board = (id: string, extra: Record<string, unknown> = {}) => ({
  schema: 1,
  id,
  title: `板书 ${id}`,
  elements: [{ id: `s_${id}`, kind: 'stroke', points: [[0, 0, 0.5]], color: '#000', size: 2, pressure: false, createdAt: 1 }],
  cards: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  createdAt: 1,
  updatedAt: 100,
  ...extra,
});
const paper = (id: string, extra: Record<string, unknown> = {}) => ({ schema: 1, id, title: `卷 ${id}`, items: [], updatedAt: 100, ...extra });
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4, 0, 255]);

try {
  // ====================== 迁移 ======================
  {
    const path = join(tmp, 'm.sqlite');
    const db1 = openDatabase(path, { upTo: 1 });
    assert.equal(schemaVersion(db1), 1);
    const r1 = new Repo(db1);
    // v1 只有核心表：直接写一行
    db1.prepare("INSERT INTO boards (id, title, data, revision, element_count, card_count, created_at, updated_at) VALUES ('b_v1', '旧', ?, 3, 1, 0, 1, 50)").run(JSON.stringify(board('b_v1', { title: '旧' })));
    void r1;
    db1.close();
    const db2 = openDatabase(path);
    assert.equal(schemaVersion(db2), SCHEMA_VERSION);
    assert.equal(SCHEMA_VERSION, MIGRATIONS.at(-1).version);
    const r2 = new Repo(db2);
    assert.equal((r2.getBoard('b_v1')?.board as { title: string }).title, '旧', '升级后原数据原样保留');
    assert.equal(r2.getBoard('b_v1')?.revision, 3);
    assert.ok(db2.prepare("SELECT name FROM sqlite_master WHERE name = 'board_history'").get(), 'v2 新表已建');
    assert.equal((db2.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
    assert.equal((db2.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys, 1);
    assert.deepEqual(migrate(db2), [], '已是最新：再跑一次迁移什么都不做');
    db2.close();
    assert.ok(existsSync(path));

    // 迁移失败整体回滚：版本不前进、半截建的表不存在
    const db3 = new DatabaseSync(':memory:');
    const bad = [
      { version: 1, name: 'ok', up: 'CREATE TABLE a (x)' },
      { version: 2, name: 'bad', up: 'CREATE TABLE b (x); THIS IS NOT SQL;' },
    ];
    assert.throws(() => migrate(db3, 2, bad), /迁移 v2.*已回滚/);
    assert.equal(schemaVersion(db3), 1);
    assert.equal(db3.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get(), undefined, '失败迁移里已执行的语句也回滚');
    db3.close();

    // 数据库比程序新：拒绝打开（不在旧程序里乱写）
    const path4 = join(tmp, 'future.sqlite');
    const db4 = new DatabaseSync(path4);
    db4.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 5}`);
    db4.close();
    assert.throws(() => openDatabase(path4), /比当前程序支持的.*更新/);
    ok('迁移：v1 → 最新版保留原数据；WAL 与外键开启；重复迁移无操作；失败迁移整体回滚；更新版本的数据库拒绝打开');
  }


  // ====================== 知识点索引（v3） ======================
  {
    const card = (id: string, kp: unknown) => ({ id, x: 0, y: 0, w: 380, reviewed: false, demo: false, versions: [], question: { type: '单选', stem: id, options: [], answer: 'A', explanation: '', checks: [], sourceRegionIds: [], ...(kp === undefined ? {} : { knowledgePoints: kp }) } });
    const path = join(tmp, 'kp.sqlite');
    const old = openDatabase(path, { upTo: 2 });
    assert.equal(schemaVersion(old), 2);
    const ins = old.prepare('INSERT INTO boards (id, title, data, revision, element_count, card_count, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 2, 1, 50)');
    ins.run('b_k1', 'k1', JSON.stringify(board('b_k1', { cards: [card('c1', ['勾股定理', '勾股定理', '相似三角形、圆']), card('c2', undefined)] })));
    ins.run('b_k2', 'k2', JSON.stringify(board('b_k2', { cards: [card('c1', ['勾股定理'])] })));
    ins.run('b_bad', 'bad', '{not json');
    old.close();
    const kdb = openDatabase(path);
    assert.equal(schemaVersion(kdb), SCHEMA_VERSION);
    const rows = () => kdb.prepare('SELECT board_id, card_id, point FROM knowledge_points ORDER BY board_id, card_id, point').all().map((r: Record<string, unknown>) => `${r.board_id}/${r.card_id}/${r.point}`);
    assert.deepEqual(rows(), ['b_k1/c1/勾股定理', 'b_k1/c1/圆', 'b_k1/c1/相似三角形', 'b_k2/c1/勾股定理'], 'v2 → v3 回填：规范化、去重；旧题卡没有知识点不出行；坏 JSON 跳过不中断');
    const kr = new Repo(kdb);
    const lk = kr.listKnowledge();
    assert.deepEqual(lk[0], { point: '勾股定理', count: 2, boards: 2 });
    assert.deepEqual(lk.slice(1).map((p: { point: string }) => p.point).sort(), ['圆', '相似三角形']);
    assert.equal(kr.listKnowledge()[0].point, '勾股定理', '按题数排序');
    // 保存板书：索引整板重建（改名、删除、新增）
    kr.putBoard(board('b_k1', { cards: [card('c1', ['勾股定理的逆定理']), card('c2', ['一次函数'])] }));
    assert.deepEqual(rows(), ['b_k1/c1/勾股定理的逆定理', 'b_k1/c2/一次函数', 'b_k2/c1/勾股定理']);
    kr.putBoard(board('b_k3', { cards: [card('x', ['一次函数'])] }));
    assert.equal(kr.listKnowledge().find((p: { point: string }) => p.point === '一次函数').boards, 2);
    // 删除板书：级联删除索引
    kr.deleteBoard('b_k2');
    assert.ok(!rows().some((r: string) => r.startsWith('b_k2/')));
    assert.equal(kr.stats().knowledgePoints, rows().length);
    // 冲突保留副本也建索引
    const cur = kr.getBoard('b_k1')!.revision;
    const res = kr.putBoard(board('b_k1', { cards: [card('c1', ['二次函数'])] }), { baseRevision: cur - 1, onConflict: 'keep-both' });
    assert.ok(res.ok && res.conflictCopy);
    assert.ok(rows().some((r: string) => r.startsWith(`${(res as { conflictCopy: { id: string } }).conflictCopy.id}/c1/勾股定理的逆定理`)), '副本保留它自己的知识点');
    assert.ok(rows().includes('b_k1/c1/二次函数'));
    kdb.close();
    ok('知识点索引：v2 → v3 迁移回填（规范化、去重、坏数据跳过）；保存板书整板重建、删除级联、冲突副本单独建索引；按题数统计跨板书知识点');
  }


  // ====================== 板书学科（v4） ======================
  {
    const path = join(tmp, 'subj.sqlite');
    const old = openDatabase(path, { upTo: 3 });
    const ins = old.prepare('INSERT INTO boards (id, title, data, revision, element_count, card_count, created_at, updated_at) VALUES (?, ?, ?, 1, 0, 0, 1, 50)');
    ins.run('b_p', 'p', JSON.stringify(board('b_p', { subject: 'physics' })));
    ins.run('b_c', 'c', JSON.stringify(board('b_c', { cards: [{ id: 'c1', gen: { params: { subject: '化学' } }, question: {} }] })));
    ins.run('b_m', 'm', JSON.stringify(board('b_m')));
    ins.run('b_x', 'x', '{broken');
    old.close();
    const sdb = openDatabase(path);
    const subj = () => Object.fromEntries(sdb.prepare('SELECT id, subject FROM boards ORDER BY id').all().map((r: Record<string, unknown>) => [r.id, r.subject]));
    assert.deepEqual(subj(), { b_c: 'chemistry', b_m: 'math', b_p: 'physics', b_x: 'math' }, 'v3 → v4 回填：存了学科用学科、旧板书按题卡推断、没有 / 坏 JSON → 数学');
    const sr = new Repo(sdb);
    assert.equal(sr.listBoards().find((b: { id: string }) => b.id === 'b_p').subject, 'physics', '列表带学科');
    sr.putBoard(board('b_m', { subject: 'chemistry' }));
    assert.equal(subj().b_m, 'chemistry', '保存时更新学科列');
    sr.putBoard(board('b_new'));
    assert.equal(subj().b_new, 'math');
    sdb.close();
    ok('板书学科：v3 → v4 迁移按 JSON / 题卡参数回填（坏数据 → 数学）；列表带学科；保存时更新');
  }


  // ====================== 历史表清理（v9）与试卷字号 ======================
  {
    const path = join(tmp, 'cleanup.sqlite');
    const old = openDatabase(path, { upTo: 4 });
    old.prepare("INSERT INTO boards (id, title, data, revision, element_count, card_count, created_at, updated_at) VALUES ('b_keep', '保留板书', ?, 1, 1, 0, 1, 50)").run(JSON.stringify(board('b_keep', { title: '保留板书' })));
    old.prepare("INSERT INTO papers (id, title, data, revision, item_count, updated_at) VALUES ('p_old', '旧卷', ?, 1, 0, 50)").run(JSON.stringify(paper('p_old')));
    old.prepare("INSERT INTO assets (id, mime, width, height, bytes, data, created_at) VALUES ('a_keep', 'image/png', 1, 1, ?, ?, 1)").run(PNG.length, PNG);
    old.prepare("INSERT INTO assets (id, mime, width, height, bytes, data, created_at) VALUES ('a_wq_old', 'image/png', 1, 1, ?, ?, 1)").run(PNG.length, PNG);
    // 模拟已停用功能（v5–v8）的表和数据（含外键依赖）
    old.exec(`
      CREATE TABLE children (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE wrong_questions (id TEXT PRIMARY KEY, data TEXT NOT NULL, subject TEXT NOT NULL DEFAULT 'math', mastered INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, child_id TEXT NOT NULL DEFAULT '');
      CREATE TABLE attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE, wrong_id TEXT NOT NULL, item_id TEXT, kp_keys TEXT NOT NULL, subject TEXT NOT NULL, result TEXT NOT NULL, cause TEXT, hints_used INTEGER NOT NULL DEFAULT 0, confidence TEXT, difficulty TEXT, source TEXT NOT NULL, created_at INTEGER NOT NULL, child_answer TEXT, photo_asset TEXT);
      CREATE TABLE kp_mastery (child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE, kp_key TEXT NOT NULL, subject TEXT NOT NULL, label TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, due_at INTEGER NOT NULL, mastered_at INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY (child_id, kp_key));
      CREATE TABLE weekly_notes (child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE, week TEXT NOT NULL, note TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (child_id, week));
      INSERT INTO children VALUES ('ch_1', '{}', 1, 1);
      INSERT INTO wrong_questions VALUES ('wq_1', '{}', 'math', 0, 1, 1, 1, 'ch_1');
      INSERT INTO attempts (child_id, wrong_id, kp_keys, subject, result, source, created_at) VALUES ('ch_1', 'wq_1', '[]', 'math', 'wrong', 'original', 1);
      INSERT INTO kp_mastery VALUES ('ch_1', 'math:x', 'math', 'x', 'new', '{}', 1, NULL, 1);
      INSERT INTO weekly_notes VALUES ('ch_1', '2026-11-16', 'hi', 'rule', 1);
      PRAGMA user_version = 8;
    `);
    old.close();
    const wdb = openDatabase(path);
    assert.equal(schemaVersion(wdb), SCHEMA_VERSION);
    for (const t of ['children', 'wrong_questions', 'attempts', 'kp_mastery', 'weekly_notes']) {
      assert.equal(wdb.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(t), undefined, `v9 清理历史表 ${t}`);
    }
    const wr = new Repo(wdb);
    assert.equal(wr.getAsset('a_wq_old'), null, 'v9 清理历史照片 a_wq_*');
    assert.ok(wr.getAsset('a_keep'), '普通白板图片保留');
    assert.ok(wr.getBoard('b_keep'), '板书数据保留');
    // 试卷字号随整份 JSON 保存：旧试卷读回没有 typography（前端按标准字号），新设置原样往返
    assert.equal((wr.getPaper('p_old')!.paper as { typography?: unknown }).typography, undefined);
    wr.putPaper(paper('p_old', { typography: { base: 17, parts: { stem: 18 } } }));
    assert.deepEqual((wr.getPaper('p_old')!.paper as { typography?: unknown }).typography, { base: 17, parts: { stem: 18 } });
    const { normalizePaper } = await import(web('exam/paperOps.ts'));
    assert.deepEqual(normalizePaper(paper('p_x')).typography, { base: 15 }, '旧试卷 → 标准字号');
    wdb.close();
    ok('历史表清理（v9）：v8 升级清理旧表与 a_wq_* 资源、保留板书/试卷/普通图片；试卷字号随 JSON 往返，旧试卷为标准字号');
  }

  const db = openDatabase(join(tmp, 'main.sqlite'));
  let clock = 1_000_000;
  const repo = new Repo(db, { now: () => clock, historyMinGapMs: 1000, historyKeep: 3 });

  // ====================== 事务 ======================
  {
    assert.throws(() =>
      repo.tx(() => {
        repo.putBoard(board('b_tx'));
        throw new Error('中途失败');
      }),
    );
    assert.equal(repo.getBoard('b_tx'), null, '外层事务失败：整体回滚');
    repo.tx(() => {
      repo.setMeta('outer', 1);
      try {
        repo.tx(() => {
          repo.setMeta('inner', 2);
          throw new Error('内层失败');
        });
      } catch {
        /* 吞掉 */
      }
    });
    assert.equal(repo.getMeta('outer'), 1);
    assert.equal(repo.getMeta('inner'), undefined, '内层（SAVEPOINT）回滚不影响外层');
    assert.equal(db.isTransaction, false);
    ok('事务：外层失败整体回滚；嵌套用 SAVEPOINT，内层失败只回滚内层；结束后没有悬挂事务');
  }

  // ====================== CRUD ======================
  {
    const r = repo.putBoard(board('b1'));
    assert.deepEqual([r.ok, (r as { revision: number }).revision], [true, 1]);
    const r2 = repo.putBoard(board('b1', { title: '改名', updatedAt: 200 }), { baseRevision: 1 });
    assert.equal((r2 as { revision: number }).revision, 2);
    assert.equal((repo.getBoard('b1')!.board as { title: string }).title, '改名');
    assert.deepEqual(
      repo.listBoards().map((b: { id: string; title: string; elementCount: number; revision: number }) => [b.id, b.title, b.elementCount, b.revision]),
      [['b1', '改名', 1, 2]],
    );
    assert.equal(repo.allBoards().length, 1);
    assert.throws(() => repo.putBoard({ id: 'x' }), /不是有效的板书/);
    assert.throws(() => repo.putBoard({ id: '../etc', elements: [] }), /不是有效的板书/);
    // tutorial 标记不入库
    repo.putBoard(board('b_t', { tutorial: true }));
    assert.equal('tutorial' in (repo.getBoard('b_t')!.board as object), false);
    assert.equal(repo.deleteBoard('b_t'), true);
    assert.equal(repo.deleteBoard('b_t'), false);

    repo.putPaper(paper('p1'));
    assert.equal((repo.getPaper('p1')!.paper as { title: string }).title, '卷 p1');
    assert.equal(repo.listPapers().length, 1);
    repo.setMeta('lastBoardId', 'b1');
    assert.equal(repo.getMeta('lastBoardId'), 'b1');
    repo.setMeta('lastBoardId', undefined);
    assert.equal(repo.getMeta('lastBoardId'), undefined);
    repo.putSnapshot('h1', 'data:image/png;base64,AAAA');
    repo.putSnapshot('h1', 'data:image/png;base64,BBBB');
    assert.equal(repo.getSnapshot('h1'), 'data:image/png;base64,AAAA', '快照按哈希不可变');

    assert.equal(repo.putAsset({ id: 'a_1', mime: 'image/png', width: 10, height: 20, data: PNG }), 'created');
    assert.equal(repo.putAsset({ id: 'a_1', mime: 'image/png', width: 1, height: 1, data: Uint8Array.of(1) }), 'exists', '资源按 id 不可变，不覆盖');
    const a = repo.getAsset('a_1')!;
    assert.deepEqual([...a.data], [...PNG], 'BLOB 原样往返');
    assert.deepEqual([a.mime, a.width, a.height, a.bytes], ['image/png', 10, 20, PNG.length]);
    assert.throws(() => repo.putAsset({ id: 'a_2', mime: 'image/svg+xml', width: 1, height: 1, data: PNG }), /位图/);
    assert.throws(() => repo.putAsset({ id: 'evil', mime: 'image/png', width: 1, height: 1, data: PNG }), /id 无效/);
    assert.deepEqual([...repo.hasAssets(['a_1', 'a_9'])], ['a_1']);
    ok('CRUD：板书（revision 递增、摘要列、校验 id、不存 tutorial）、试卷、元数据、快照（不可变）、图片 BLOB（原样往返、不可变、只收位图）');
  }

  // ====================== 冲突与历史 ======================
  {
    // 另一个窗口已把 b1 存到 rev 3；本窗口还以为是 rev 2
    clock += 5000;
    repo.putBoard(board('b1', { title: '别处的修改', updatedAt: 300 }), { baseRevision: 2 });
    const c = repo.putBoard(board('b1', { title: '我的修改', updatedAt: 310 }), { baseRevision: 2 });
    assert.deepEqual(c, { ok: false, conflict: { revision: 3, updatedAt: 300 } }, '默认拒绝并告知当前版本');
    assert.equal((repo.getBoard('b1')!.board as { title: string }).title, '别处的修改', '拒绝时什么都不改');
    const kb = repo.putBoard(board('b1', { title: '我的修改', updatedAt: 310 }), { baseRevision: 2, onConflict: 'keep-both' });
    assert.equal(kb.ok, true);
    const copy = (kb as { conflictCopy: { id: string; title: string } }).conflictCopy;
    assert.match(copy.title, /^别处的修改（冲突保留 /);
    assert.equal((repo.getBoard('b1')!.board as { title: string }).title, '我的修改', '客户端版本占用原 id');
    const cb = repo.getBoard(copy.id)!.board as { id: string; title: string; elements: unknown[] };
    assert.deepEqual([cb.id, cb.title, cb.elements.length], [copy.id, copy.title, 1], '服务器那份完整另存为副本（JSON 内 id/标题同步改写）');
    // 没有 baseRevision（新建或不关心）：直接写
    assert.equal(repo.putBoard(board('b1', { updatedAt: 320 })).ok, true);

    // 历史：间隔内的连续保存只留一份；超过间隔再留；最多保留 historyKeep 份；删板书级联删历史
    const before = repo.boardHistory('b1').length;
    repo.putBoard(board('b1', { updatedAt: 330 }));
    assert.equal(repo.boardHistory('b1').length, before, '间隔内不重复记历史');
    for (let i = 0; i < 6; i++) {
      clock += 2000;
      repo.putBoard(board('b1', { title: `第${i}次`, updatedAt: 400 + i }));
    }
    const h = repo.boardHistory('b1');
    assert.equal(h.length, 3, '只保留最近 3 份');
    assert.equal(h[0].title, '第4次', '最新的历史 = 最后一次保存之前的版本');
    assert.equal((repo.historyEntry('b1', h[0].id) as { title: string }).title, '第4次');
    assert.equal(repo.historyEntry('b1', 999999), null);
    repo.deleteBoard('b1');
    assert.equal(repo.boardHistory('b1').length, 0, '删除板书级联删除历史');

    // 试卷同样的冲突规则
    repo.putPaper(paper('p1', { title: 'A' }), { baseRevision: 1 });
    const pc = repo.putPaper(paper('p1', { title: 'B' }), { baseRevision: 1, onConflict: 'keep-both' });
    assert.match((pc as { conflictCopy: { title: string } }).conflictCopy.title, /^A（冲突保留/);
    ok('冲突：版本号落后默认拒绝（不改任何东西）；「两份都保留」把服务器那份另存副本、客户端占原 id；历史版本按间隔记录、限量保留、随板书级联删除；试卷同规则');
  }

  // ====================== 导入 ======================
  {
    repo.putBoard(board('b_new', { title: '服务器较新', updatedAt: 900 }));
    repo.putBoard(board('b_old', { title: '服务器较旧', updatedAt: 10 }));
    repo.setMeta('lastBoardId', 'b_new');
    const bundle = {
      importId: 'imp_1',
      device: 'test',
      boards: [board('b_new', { title: '浏览器旧', updatedAt: 500 }), board('b_old', { title: '浏览器较新', updatedAt: 600 }), board('b_add'), { id: 'bad' }],
      papers: [paper('p_add')],
      meta: { lastBoardId: 'b_add', lastPaperId: 'p_add' },
      snapshots: [{ hash: 'h_imp', data: 'data:x' }],
    };
    const s = repo.importBundle(bundle);
    assert.deepEqual(s.boards, { added: 1, updated: 1, kept: 1, invalid: 1 });
    assert.deepEqual(s.papers, { added: 1, updated: 0, kept: 0, invalid: 0 });
    assert.equal(s.meta, 1, '服务器已有 lastBoardId：不覆盖；lastPaperId 采用');
    assert.equal(repo.getMeta('lastBoardId'), 'b_new');
    assert.equal(repo.getMeta('lastPaperId'), 'p_add');
    assert.equal((repo.getBoard('b_new')!.board as { title: string }).title, '服务器较新', '同 id 取较新的一方');
    assert.equal((repo.getBoard('b_old')!.board as { title: string }).title, '浏览器较新');
    assert.equal(repo.boardHistory('b_old').at(0)?.reason, 'import', '被导入覆盖的旧版本记入历史');
    const again = repo.importBundle(bundle);
    assert.equal(again.replayed, true, '同一 importId 重放：不重复计入');
    assert.deepEqual(again.boards, s.boards);
    assert.equal(repo.listImports().length, 1);

    // 原子性：中途出错 → 整批回滚
    class Failing extends Repo {
      putPaper(): never {
        throw new Error('磁盘满（模拟）');
      }
    }
    const f = new Failing(db, { now: () => clock });
    assert.throws(() => f.importBundle({ importId: 'imp_2', boards: [board('b_atomic')], papers: [paper('p_x')] }), /磁盘满/);
    assert.equal(repo.getBoard('b_atomic'), null, '同一批里先写的板书也回滚');
    assert.equal(repo.listImports().length, 1, '失败的导入不留记录（可重试）');
    ok('导入：整批一个事务、同 id 取较新、元数据只补不覆盖、无效记录计数、被覆盖的旧版本进历史、同 importId 幂等、中途失败整体回滚');
  }

  // ====================== HTTP 接口（进程内 inject） ======================
  const { buildApp } = await import(srv('app.ts'));
  const apiDb = openDatabase(join(tmp, 'api.sqlite'));
  const apiRepo = new Repo(apiDb);
  const app = await buildApp(apiRepo, { logger: false, serveWeb: false });
  await app.ready();
  {
    const put = (id: string, doc: unknown, extra: Record<string, unknown> = {}) => app.inject({ method: 'PUT', url: `/api/data/boards/${id}`, payload: { doc, ...extra } });
    let r = await put('b_h', board('b_h'));
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().revision, 1);
    r = await app.inject({ method: 'GET', url: '/api/data/boards/b_h' });
    assert.equal(r.json().board.id, 'b_h');
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal((await app.inject({ method: 'GET', url: '/api/data/boards/nope' })).statusCode, 404);
    assert.equal((await put('b_h', board('other'))).statusCode, 400, 'id 与路径不一致');
    await put('b_h', board('b_h'), { baseRevision: 1 });
    r = await put('b_h', board('b_h'), { baseRevision: 1 });
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().error.code, 'CONFLICT');
    assert.equal(r.json().error.detail.revision, 2);
    r = await put('b_h', board('b_h'), { baseRevision: 1, onConflict: 'keep-both' });
    assert.ok(r.json().conflictCopy?.id);
    r = await app.inject({ method: 'PUT', url: '/api/data/assets/a_http?w=3&h=4&createdAt=7', headers: { 'content-type': 'image/png' }, payload: Buffer.from(PNG) });
    assert.equal(r.json().result, 'created');
    r = await app.inject({ method: 'GET', url: '/api/data/assets/a_http' });
    assert.equal(r.headers['content-type'], 'image/png');
    assert.equal(r.headers['x-asset-width'], '3');
    assert.deepEqual([...r.rawPayload], [...PNG]);
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/data/all' })).statusCode, 400, '清空必须带确认头');
    r = await app.inject({ method: 'GET', url: '/api/data/status' });
    assert.equal(r.json().schemaVersion, SCHEMA_VERSION);
    assert.equal(r.json().boards, 2);
    assert.equal(r.json().knowledgePoints, 0);
    await put('b_kp', board('b_kp', { cards: [{ id: 'c1', question: { knowledgePoints: ['勾股定理', '  勾股定理'] } }, { id: 'c2', question: { knowledgePoints: ['勾股定理', '相似三角形'] } }] }));
    r = await app.inject({ method: 'GET', url: '/api/data/knowledge' });
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.json().points, [
      { point: '勾股定理', count: 2, boards: 1 },
      { point: '相似三角形', count: 1, boards: 1 },
    ]);
    assert.equal((await app.inject({ method: 'GET', url: '/api/data/status' })).json().knowledgePoints, 3);
    ok('HTTP：板书 PUT/GET/404/路径校验、409 冲突带当前版本、两份都保留、图片二进制上传与下载（宽高头）、清空需确认、状态接口、跨板书知识点统计');

    // 独立知识点库：全局知识点库 + 单白板知识点库 CRUD、AI 识别/出题自动收录、重命名自动合并、删除清理
    let kr = await app.inject({
      method: 'POST',
      url: '/api/data/knowledge-library/upsert',
      payload: {
        points: ['勾股定理', '一元二次方程', '勾股定理'],
        subject: 'math',
        grade: '八年级',
        source: 'ai_recognize',
        boardId: 'b_kp',
        addToGlobal: true,
        addToBoard: true,
      },
    });
    assert.equal(kr.statusCode, 200);
    assert.equal(kr.json().addedGlobal, 2);
    assert.equal(kr.json().addedBoard, 2);

    // 再次由 AI 出题收录同知识点：不重复建行，递增 usageCount
    kr = await app.inject({
      method: 'POST',
      url: '/api/data/knowledge-library/upsert',
      payload: { points: ['一元二次方程'], subject: 'math', source: 'ai_generate', boardId: 'b_kp' },
    });
    assert.equal(kr.json().addedGlobal, 0);
    assert.equal(kr.json().addedBoard, 0);

    // 查询全局库：包含 cardCount + usageCount
    const gList = (await app.inject({ method: 'GET', url: '/api/data/knowledge-library?scope=global&subject=math' })).json();
    assert.equal(gList.total, 2);
    const gg = gList.items.find((x: { point: string }) => x.point === '勾股定理');
    assert.equal(gg.cardCount, 2);
    assert.equal(gg.source, 'ai_recognize');

    // 查询单白板库：同时合并 board_knowledge_library 与 b_kp 题卡上的「相似三角形」
    const bList = (await app.inject({ method: 'GET', url: '/api/data/knowledge-library?scope=board&boardId=b_kp' })).json();
    assert.equal(bList.total, 3);
    const bSim = bList.items.find((x: { point: string }) => x.point === '相似三角形');
    assert.equal(bSim.inGlobal, false);
    assert.equal(bSim.cardCount, 1);

    // 全局改名撞重自动合并 & 置顶
    const quad = gList.items.find((x: { point: string }) => x.point === '一元二次方程');
    kr = await app.inject({
      method: 'PATCH',
      url: `/api/data/knowledge-library/${quad.id}`,
      payload: { pinned: true, note: '配方法与公式法' },
    });
    assert.equal(kr.statusCode, 200);
    assert.equal(kr.json().item.pinned, true);
    assert.equal(kr.json().item.note, '配方法与公式法');

    // 单板改名与移除
    kr = await app.inject({
      method: 'PATCH',
      url: '/api/data/knowledge-library/board/b_kp',
      payload: { oldPoint: '一元二次方程', point: '一元二次方程求解' },
    });
    assert.equal(kr.statusCode, 200);
    kr = await app.inject({
      method: 'POST',
      url: '/api/data/knowledge-library/board/b_kp/delete',
      payload: { points: ['一元二次方程求解'] },
    });
    assert.equal(kr.json().deleted, 1);

    // 全局删除
    kr = await app.inject({ method: 'DELETE', url: `/api/data/knowledge-library/${gg.id}` });
    assert.equal(kr.json().deleted, true);
    kr = await app.inject({ method: 'DELETE', url: `/api/data/knowledge-library/${quad.id}` });
    assert.equal(kr.json().deleted, true);
    ok('HTTP：独立知识点库（全局库 + 单白板库增删改查、AI 识别/出题自动收录去重、单板融合题卡统计）');
  }

  // ====================== 前端存储门面（在线 / 离线 / 补发 / 冲突） ======================
  const api = await import(web('persistence/api.ts'));
  let down = false;
  api.setTransport(async (url: string, init: RequestInit) => {
    if (down) throw new TypeError('fetch failed');
    let payload: string | Buffer | undefined;
    const b = init.body as unknown;
    if (typeof b === 'string') payload = b;
    else if (b instanceof Blob) payload = Buffer.from(await b.arrayBuffer());
    const res = await app.inject({ method: (init.method ?? 'GET') as 'GET', url, headers: init.headers as Record<string, string>, payload });
    return new Response(res.statusCode === 204 ? null : new Uint8Array(res.rawPayload), { status: res.statusCode, headers: res.headers as Record<string, string> });
  });
  const storage = await import(web('persistence/storage.ts'));
  const { db: local } = await import(web('persistence/db.ts'));
  const notices: { kind: string; copyTitle?: string }[] = [];
  storage.onStorageNotice((x: { kind: string }) => notices.push(x));
  {
    const sdb = storage.db;
    await sdb.putBoard(board('b_f', { title: '在线保存' }));
    assert.equal(storage.syncStatus.get().pending, 0, '在线：立即同步');
    assert.equal(storage.syncStatus.get().mode, 'online');
    assert.equal((apiRepo.getBoard('b_f')!.board as { title: string }).title, '在线保存');
    assert.equal(((await local.getBoard('b_f')) as { __rev?: number }).__rev, 1, '本机镜像记下服务器版本号');

    // 服务器掉线：写入照常成功、进队列、读本机
    down = true;
    await sdb.putBoard(board('b_f', { title: '离线改动 1', updatedAt: 200 }));
    await sdb.putBoard(board('b_f', { title: '离线改动 2', updatedAt: 210 }));
    await sdb.putAsset({ id: 'a_off', blob: new Blob([PNG], { type: 'image/png' }), mime: 'image/png', width: 1, height: 1, bytes: PNG.length, createdAt: 1 });
    await sdb.setMeta('lastBoardId', 'b_f');
    const st = storage.syncStatus.get();
    assert.equal(st.mode, 'offline');
    assert.equal(st.pending, 3, '同一块板书的多次改动合并为一条（板书 + 图片 + 元数据 = 3）');
    assert.equal((await local.listOutbox()).length, 3, '队列持久化在本机（刷新页面也不丢）');
    assert.equal(((await sdb.getBoard('b_f')) as { title: string }).title, '离线改动 2', '读：队列里的未同步改动优先');
    assert.ok((await sdb.listBoards()).some((b: { id: string; title: string }) => b.id === 'b_f' && b.title === '离线改动 2'));
    assert.equal((apiRepo.getBoard('b_f')!.board as { title: string }).title, '在线保存', '服务器上还是旧的');

    // 模拟刷新页面：内存状态清空，只剩本机队列
    storage._resetStorageForTest();
    // 恢复连接 → 补发
    down = false;
    await storage.flush();
    assert.equal(storage.syncStatus.get().pending, 0);
    assert.equal((apiRepo.getBoard('b_f')!.board as { title: string }).title, '离线改动 2', '恢复后按序补发');
    assert.ok(apiRepo.getAsset('a_off'), '图片先于板书补发');
    assert.equal(apiRepo.getMeta('lastBoardId'), 'b_f');
    assert.equal((await local.listOutbox()).length, 0);

    // 冲突：别的设备在此期间改了这块板书 → 两份都保留
    apiRepo.putBoard(board('b_f', { title: '另一台设备', updatedAt: 999 }));
    await sdb.putBoard(board('b_f', { title: '本机继续写', updatedAt: 1000 }));
    assert.equal((apiRepo.getBoard('b_f')!.board as { title: string }).title, '本机继续写');
    const cn = notices.find((x) => x.kind === 'conflict');
    assert.ok(cn && /^另一台设备（冲突保留/.test(cn.copyTitle ?? ''), '冲突提示带副本标题');
    assert.ok(apiRepo.listBoards().some((b: { title: string }) => b.title.startsWith('另一台设备（冲突保留')));

    // 服务器拒绝（数据无效）：丢掉那一条、提示、不阻塞后面的
    await assert.rejects(sdb.putBoard({ id: 'bad/id', elements: [] } as never));
    assert.ok(notices.some((x) => x.kind === 'dropped'));
    assert.equal(storage.syncStatus.get().pending, 0);
    ok('存储门面：在线立即同步并记版本号；离线写入照常成功、同对象合并、队列持久化、读取以未同步改动为准；「刷新」后恢复连接按序补发（图片先于板书）；冲突两份都保留并提示；服务器拒绝的改动不阻塞队列');
  }

  // ====================== 浏览器 IndexedDB → SQLite 一次性导入 ======================
  {
    // 换一个全新的浏览器库与服务器库
    (globalThis as Record<string, unknown>).indexedDB = createFakeIndexedDB();
    const { db: legacy } = await import(web('persistence/db.ts') + '?legacy');
    const { importLocalData, httpImportApi, IMPORT_FLAG } = await import(web('persistence/migrateLocal.ts'));
    await legacy.putBoard(board('b_l1', { title: '浏览器里的板书', updatedAt: 50 }));
    await legacy.putBoard(board('b_l2', { cards: [{ id: 'c1' }] }));
    await legacy.putPaper(paper('p_l1'));
    await legacy.setMeta('lastBoardId', 'b_l1');
    await legacy.putSnapshot('h_l', 'data:image/png;base64,QQ==');
    await legacy.putAsset({ id: 'a_l1', blob: new Blob([PNG], { type: 'image/png' }), mime: 'image/png', width: 5, height: 6, bytes: PNG.length, createdAt: 3 });
    await legacy.putAsset({ id: 'a_http', blob: new Blob([PNG], { type: 'image/png' }), mime: 'image/png', width: 5, height: 6, bytes: PNG.length, createdAt: 3 });

    // 服务器连不上：推迟，不写标记
    const deferred = await importLocalData(legacy, httpImportApi, { reachable: async () => false });
    assert.equal(deferred.kind, 'deferred');
    assert.equal(await legacy.getMeta(IMPORT_FLAG), undefined);

    // 提交阶段失败：结果为 failed，本机数据与标记都不动
    const failing = { ...httpImportApi, importBundle: async () => Promise.reject(new Error('网络中断（模拟）')) };
    const failed = await importLocalData(legacy, failing, {});
    assert.equal(failed.kind, 'failed');
    assert.ok(apiRepo.getAsset('a_l1'), '图片阶段已完成（只传服务器没有的 a_l1；a_http 已存在被跳过）');
    assert.equal(apiRepo.getBoard('b_l1'), null, '板书没有写入');
    assert.equal(await legacy.getMeta(IMPORT_FLAG), undefined, '失败不写完成标记（下次启动重试）');
    assert.equal((await legacy.allBoards()).length, 2, '失败时原数据一条不少');
    const importId = await legacy.getMeta('serverImportId');
    assert.ok(importId, '导入 id 先记在本机（重试复用，服务器去重）');

    const done = await importLocalData(legacy, httpImportApi, { device: 'check' });
    assert.equal(done.kind, 'done');
    assert.deepEqual(done.summary.boards, { added: 2, updated: 0, kept: 0, invalid: 0 });
    // 上一次失败的尝试已经把缺的图片传上去了（图片上传幂等）：这次全部跳过
    assert.deepEqual(done.assets, { uploaded: 0, existing: 2, unreadable: 0 }, '服务器已有的图片跳过，只传缺的');
    assert.equal((apiRepo.getBoard('b_l1')!.board as { title: string }).title, '浏览器里的板书');
    assert.ok(apiRepo.getPaper('p_l1'));
    assert.deepEqual([...apiRepo.getAsset('a_l1')!.data], [...PNG]);
    assert.equal(apiRepo.getSnapshot('h_l'), 'data:image/png;base64,QQ==');
    assert.equal(apiRepo.listImports()[0].id, importId, '用的是先前记下的导入 id');
    assert.equal((await legacy.getMeta(IMPORT_FLAG)).done, true);
    assert.equal((await legacy.allBoards()).length, 2, '导入成功后浏览器里的原数据仍保留（作离线缓存）');
    assert.ok(await legacy.getAsset('a_l1'));
    assert.equal((await importLocalData(legacy, httpImportApi, {})).kind, 'already', '每个浏览器只导入一次');

    // 空浏览器：标记为完成，不发请求
    (globalThis as Record<string, unknown>).indexedDB = createFakeIndexedDB();
    const { db: empty } = await import(web('persistence/db.ts') + '?empty');
    let called = 0;
    const counting = { existingAssets: async () => (called++, []), putAsset: async () => void called++, importBundle: async () => (called++, {}) };
    assert.equal((await importLocalData(empty, counting, {})).kind, 'empty');
    assert.equal(called, 0);
    ok('一次性导入：服务器不可达则推迟；提交失败不写完成标记、原数据不动、导入 id 先落本机；成功后板书/试卷/图片（跳过已有）/快照/元数据都进 SQLite，浏览器原数据保留；只导入一次；空浏览器不发请求');
  }

  {
    const src = new Repo(openDatabase(':memory:'));
    const dst = new Repo(openDatabase(':memory:'));
    const from = await buildApp(src, { logger: false, serveWeb: false });
    const to = await buildApp(dst, { logger: false, serveWeb: false });
    src.putBoard(board('transfer'));
    src.putBoard(board('transfer', { title: '更新' }));
    src.putBoard(board('shared'));
    dst.putBoard(board('shared', { title: '新电脑上的版本' }));
    src.putPaper(paper('exam'));
    src.putAsset({ id: 'a_picture', mime: 'image/png', width: 1, height: 1, data: PNG });
    src.putBankQuestion({ id: 'q1', question: { stem: '1+1', knowledgePoints: ['加法'] }, tags: ['例题'] });
    src.upsertKnowledgePoints({ points: ['加法', '减法'], boardId: 'transfer', addToBoard: true });
    dst.upsertKnowledgePoints({ points: ['加法'] });
    src.db.exec(`INSERT INTO knowledge_graph_edges (id, from_id, to_id, created_at, updated_at)
      SELECT 'edge', a.id, b.id, 1, 1 FROM knowledge_library a, knowledge_library b WHERE a.point='加法' AND b.point='减法'`);
    src.db.exec("INSERT INTO ai_settings VALUES ('private', 'SECRET_VALUE')");
    const url = '/api/data/backup';
    const headers = { 'x-confirm': 'merge-backup', 'content-type': 'application/json' };
    assert.equal((await from.inject({ url, remoteAddress: '192.168.1.5' })).statusCode, 403);
    const file = await from.inject({ url });
    assert.equal(file.statusCode, 200);
    assert.ok(!file.body.includes('SECRET_VALUE'));
    const restore = (payload: string) => to.inject({ method: 'POST', url, headers, payload });
    assert.equal((await restore(file.body.replace('更新', '损坏'))).statusCode, 400);
    const broken = file.json();
    broken.payload.tables.papers[0].data = 'bad';
    const { createHash } = await import('node:crypto');
    broken.checksum = createHash('sha256').update(JSON.stringify(broken.payload)).digest('hex');
    assert.equal((await restore(JSON.stringify(broken))).statusCode, 400);
    assert.equal(dst.getAsset('a_picture'), null);
    assert.equal(dst.getBoard('transfer'), null);
    const result = await restore(file.body);
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().added.boards, 1);
    assert.equal(dst.getBoard('shared').board.title, '新电脑上的版本');
    assert.equal(dst.getMeta('lastBoardId'), 'transfer');
    assert.equal(dst.getPaper('exam').paper.title, '卷 exam');
    assert.deepEqual([...dst.getAsset('a_picture').data], [...PNG]);
    assert.equal(dst.boardHistory('transfer').length, 1);
    assert.equal(dst.db.prepare('SELECT count(*) AS n FROM knowledge_library').get().n, 2);
    assert.equal(dst.db.prepare('SELECT point FROM bank_question_kps').get().point, '加法');
    assert.equal(dst.db.prepare('SELECT from_id FROM knowledge_graph_edges').get().from_id,
      dst.db.prepare("SELECT id FROM knowledge_library WHERE point='加法'").get().id);
    dst.db.exec("UPDATE knowledge_library SET point='减法运算', norm_key='减法运算' WHERE point='减法'");
    assert.ok(Object.values((await restore(file.body)).json().added).every(count => count === 0));
    await from.close();
    await to.close();
    src.db.close();
    dst.db.close();
    ok('跨机备份：图片、历史、试卷、题库和知识点合并，保留本机版本，排除凭证，校验失败回滚，重复导入不重复写入');
  }

  await app.close();
  apiDb.close();
  db.close();
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n全部 ${n} 项通过`);
