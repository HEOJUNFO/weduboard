// AI 知识图谱全链路校验：
// 1. SQLite 迁移 v14 → v15：已有全局知识点自动回填为图谱节点；
// 2. 确定性分专题 + 拓扑分层布局与增量落位：带环安全、零重叠、尊重锁定坐标；
// 3. 每次新增知识点（手动 / 目录 / 题库录入）同步入图，并自动防抖触发后台 AI 增量织网；
// 4. 教师手动调整（拖拽锁位、改专题、手动连线、反转方向、改标签、删边）持久化，且在「AI 重构图谱」时严格保留；
// 5. 知识点改名合并与删除时，图谱节点与关系边同步迁移/级联清理（无悬空边、无自环）；
// 6. 未配置模型时的离线启发式专题归类与同题共现兜底连边。
// 用法：npm run check:kg
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'wb-kg-'));
process.env.WEDUBOARD_DB_PATH = join(tmp, 'kg.sqlite');
process.env.WEDUBOARD_ACCESS_CODES = '';
process.env.WEDUBOARD_AI_BASE_URL = '';
process.env.WEDUBOARD_AI_API_KEY = '';
process.env.WEDUBOARD_AI_MODEL = '';
process.env.LOG_LEVEL = 'silent';

const srv = (p: string) => new URL(`../server/src/${p}`, import.meta.url).href;
let stepNo = 0;
const ok = (msg: string) => console.log(`✔ ${++stepNo}. ${msg}`);

const { openDatabase, SCHEMA_VERSION } = await import(srv('storage/sqlite.ts'));
const { Repo } = await import(srv('storage/repo.ts'));
const { buildApp } = await import(srv('app.ts'));
const { waitForKnowledgeGraphWeave, weaveKnowledgeGraph } = await import(srv('knowledgeGraph.ts'));
const { computeKnowledgeGraphLayout, placeIncrementalNode, KG_NODE_W, KG_NODE_H } = await import(srv('shared/knowledgeGraph.ts'));
const { setActiveHarnessStore } = await import(srv('harness/modelRouter.ts'));
const {
  DEFAULT_FORCE_SETTINGS,
  hitTestEdge,
  hitTestNode,
  stepForceSimulation,
  syncSimNodes,
} = await import(new URL('../web/src/knowledge/obsidianPhysics.ts', import.meta.url).href);

function writeJson(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function parsePromptNodes(userText: string): { id: string; point: string }[] {
  const out: { id: string; point: string }[] = [];
  for (const line of userText.split('\n')) {
    const m = line.match(/^\-\s+(kp_[\w-]+)\s*\|\s*([^|\n]+)/);
    if (m) out.push({ id: m[1].trim(), point: m[2].trim() });
  }
  return out;
}

// ---------------- 本地假 AI 网关（根据输入节点 id 返回真实感专题与语义关系） ----------------
const aiCalls: { mode: string; count: number; points: string[] }[] = [];
const mockServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw) as { messages: { role: string; content: string }[] };
    const userMsg = body.messages.find((m) => m.role === 'user')?.content ?? '';
    const isRebuild = userMsg.includes('全图重构');
    const parsed = parsePromptNodes(userMsg);
    const byPoint = new Map(parsed.map((n) => [n.point, n.id]));
    aiCalls.push({ mode: isRebuild ? 'rebuild' : 'incremental', count: parsed.length, points: parsed.map((n) => n.point) });

    const clusterOf = (pt: string) => {
      if (/函数|抛物线/.test(pt)) return '函数';
      if (/方程|韦达|判别式/.test(pt)) return '方程与不等式';
      if (/三角形|勾股/.test(pt)) return '三角形';
      return '综合专题';
    };

    const nodeClusters = parsed.map((n) => ({ id: n.id, cluster: clusterOf(n.point) }));
    const edges: { fromId: string; toId: string; relation: string; label: string; weight: number }[] = [];
    const link = (a: string, b: string, relation: string, label: string) => {
      const idA = byPoint.get(a);
      const idB = byPoint.get(b);
      if (idA && idB && idA !== idB) edges.push({ fromId: idA, toId: idB, relation, label, weight: 1.1 });
    };
    link('一元一次方程', '一元二次方程', 'prerequisite', '升次进阶');
    link('一元二次方程', '二次函数', 'prerequisite', '根与零点');
    link('一元二次方程', '韦达定理', 'contains', '根与系数');
    link('二次函数', '韦达定理', 'related', '综合压轴');
    link('勾股定理', '相似三角形', 'related', '几何综合');

    return writeJson(res, 200, {
      choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ nodeClusters, edges }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 40, completion_tokens: 60 },
    });
  }
  writeJson(res, 404, { error: 'not found' });
});

await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
const mockPort = (mockServer.address() as AddressInfo).port;
const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

try {
  // ---------------- 1. 验证布局引擎：带环安全、零重叠、尊重锁定坐标 ----------------
  const cycNodes = [
    { id: 'n1', point: 'A', cluster: '函数', x: null, y: null, pinnedPos: false },
    { id: 'n2', point: 'B', cluster: '函数', x: null, y: null, pinnedPos: false },
    { id: 'n3', point: 'C', cluster: '函数', x: 900, y: 500, pinnedPos: true },
    { id: 'n4', point: 'D', cluster: '三角形', x: null, y: null, pinnedPos: false },
  ];
  const cycEdges = [
    { fromId: 'n1', toId: 'n2', relation: 'prerequisite' as const },
    { fromId: 'n2', toId: 'n1', relation: 'prerequisite' as const }, // 刻意构造环路
  ];
  const laid = computeKnowledgeGraphLayout(cycNodes, cycEdges, { respectPinned: true });
  assert.deepEqual(laid.get('n3'), { x: 900, y: 500 }, '锁定坐标必须原封不动');
  const coords = [...laid.values()];
  for (let i = 0; i < coords.length; i++) {
    for (let j = i + 1; j < coords.length; j++) {
      const overlap = Math.abs(coords[i].x - coords[j].x) < KG_NODE_W && Math.abs(coords[i].y - coords[j].y) < KG_NODE_H;
      assert.equal(overlap, false, '布局结果不得出现节点重叠');
    }
  }
  const incPos = placeIncrementalNode(
    { id: 'n5', point: 'E', cluster: '函数', x: null, y: null, pinnedPos: false },
    [
      { id: 'n1', cluster: '函数', x: laid.get('n1')!.x, y: laid.get('n1')!.y },
      { id: 'n2', cluster: '函数', x: laid.get('n2')!.x, y: laid.get('n2')!.y },
    ],
    [{ fromId: 'n1', toId: 'n5', relation: 'prerequisite' }],
  );
  assert.ok(Number.isFinite(incPos.x) && Number.isFinite(incPos.y));
  assert.ok(
    Math.abs(incPos.x - laid.get('n1')!.x) >= KG_NODE_W || Math.abs(incPos.y - laid.get('n1')!.y) >= KG_NODE_H,
    '增量落位不得与已有节点重叠',
  );
  ok('布局引擎通过：带环安全、零重叠、尊重 pinnedPos 且增量落位精准');

  // ---------------- 1b. 验证 Obsidian 力导向物理引擎：收敛无 NaN、无重叠、锁位不动、精准命中 ----------------
  const obsApiNodes = [
    { id: 'o1', point: '欧姆定律', subject: 'physics', grade: '九年级', source: 'manual', note: '', pinned: false, usageCount: 1, cardCount: 2, bankCount: 1, boardCount: 1, cluster: '恒定电路', x: 0, y: 0, pinnedPos: false, status: 'linked' as const, createdAt: 1, updatedAt: 1 },
    { id: 'o2', point: '串联电路', subject: 'physics', grade: '九年级', source: 'manual', note: '', pinned: false, usageCount: 1, cardCount: 1, bankCount: 1, boardCount: 1, cluster: '恒定电路', x: 0, y: 0, pinnedPos: false, status: 'linked' as const, createdAt: 1, updatedAt: 1 },
    { id: 'o3', point: '动态电路分析', subject: 'physics', grade: '九年级', source: 'manual', note: '', pinned: false, usageCount: 1, cardCount: 1, bankCount: 0, boardCount: 1, cluster: '恒定电路', x: 260, y: -120, pinnedPos: true, status: 'linked' as const, createdAt: 1, updatedAt: 1 },
    { id: 'o4', point: '并联电路', subject: 'physics', grade: '九年级', source: 'manual', note: '', pinned: false, usageCount: 1, cardCount: 0, bankCount: 0, boardCount: 0, cluster: '恒定电路', x: 0, y: 0, pinnedPos: false, status: 'linked' as const, createdAt: 1, updatedAt: 1 },
  ];
  const obsEdges = [
    { id: 'oe1', subject: 'physics', fromId: 'o1', toId: 'o2', relation: 'prerequisite' as const, label: '推导基础', weight: 1.2, origin: 'ai' as const, createdAt: 1, updatedAt: 1 },
    { id: 'oe2', subject: 'physics', fromId: 'o2', toId: 'o3', relation: 'related' as const, label: '综合应用', weight: 1, origin: 'ai' as const, createdAt: 1, updatedAt: 1 },
    { id: 'oe3', subject: 'physics', fromId: 'o2', toId: 'o4', relation: 'contrast' as const, label: '串并联对比', weight: 1, origin: 'manual' as const, createdAt: 1, updatedAt: 1 },
  ];
  const simNodes = syncSimNodes([], obsApiNodes, obsEdges, { forceOrganicInit: true });
  let simAlpha = 1;
  for (let i = 0; i < 160; i++) {
    simAlpha = stepForceSimulation(simNodes, obsEdges, DEFAULT_FORCE_SETTINGS, simAlpha);
  }
  assert.ok(simAlpha < 0.15, '力导向模拟应平滑收敛降温');
  for (const n of simNodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), '模拟坐标不得出现 NaN/Infinity');
  }
  const pinnedSim = simNodes.find((n) => n.id === 'o3')!;
  assert.equal(pinnedSim.x, 260, '物理模拟必须严格固定 pinnedPos 节点的 x');
  assert.equal(pinnedSim.y, -120, '物理模拟必须严格固定 pinnedPos 节点的 y');
  const hubNode = simNodes.find((n) => n.id === 'o2')!;
  const leafNode = simNodes.find((n) => n.id === 'o4')!;
  assert.ok(hubNode.radius > leafNode.radius, '连接度更高的枢纽节点半径应大于外围节点');
  const hitN = hitTestNode(simNodes, hubNode.x, hubNode.y, 1, 1);
  assert.equal(hitN?.id, 'o2', '节点命中检测应精准返回对应节点');
  const srcSim = simNodes.find((n) => n.id === 'o1')!;
  const hitE = hitTestEdge(simNodes, obsEdges, (srcSim.x + hubNode.x) / 2, (srcSim.y + hubNode.y) / 2, 1);
  assert.ok(hitE !== null, '曲线边命中检测应能拾取连线');
  ok('Obsidian 力导向物理引擎通过：收敛稳定、锁位固定、枢纽半径缩放与精准拾取');

  // ---------------- 2. 验证 v14 → v15 迁移回填 ----------------
  const migPath = join(tmp, 'mig-v14.sqlite');
  const v14Db = openDatabase(migPath, { upTo: 14 });
  v14Db
    .prepare(
      `INSERT INTO knowledge_library (id, point, norm_key, subject, grade, source, note, pinned, usage_count, created_at, updated_at)
       VALUES ('kp_old_1', '一元一次方程', '一元一次方程', 'math', '七年级', 'manual', '', 0, 1, 1000, 1000)`,
    )
    .run();
  v14Db.close();

  const migrated = openDatabase(migPath);
  assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  const backfilled = migrated.prepare('SELECT kp_id, subject, status FROM knowledge_graph_nodes WHERE kp_id = ?').get('kp_old_1') as
    | { kp_id: string; subject: string; status: string }
    | undefined;
  assert.ok(backfilled, 'v15 迁移必须回填既有全局知识点到 knowledge_graph_nodes');
  assert.equal(backfilled.subject, 'math');
  assert.equal(backfilled.status, 'pending');
  migrated.close();
  ok('SQLite v14 → v15 迁移成功回填已有知识点');

  // ---------------- 3. 离线兜底（无模型时仍按专题关键词 + 同题共现自动归类连边） ----------------
  const offlineDb = openDatabase(':memory:');
  const offlineRepo = new Repo(offlineDb);
  setActiveHarnessStore(null);
  offlineRepo.putBankQuestion({
    id: 'bq_off_1',
    origin: 'own',
    subject: 'math',
    grade: '九年级',
    type: '解答',
    difficulty: '中等',
    question: {
      stem: '已知二次函数与一元二次方程综合题',
      knowledgePoints: ['二次函数', '一元二次方程'],
    },
  });
  const offRes = await weaveKnowledgeGraph(offlineRepo, {
    subject: 'math',
    mode: 'incremental',
    allowOfflineFallback: true,
  });
  assert.equal(offRes.usedAi, false);
  assert.equal(offRes.snapshot.nodes.length, 2);
  assert.equal(offRes.snapshot.edges.length, 1, '离线模式应基于同题共现建立关联边');
  assert.equal(offRes.snapshot.edges[0].relation, 'related');
  assert.ok(offRes.snapshot.nodes.some((n) => n.point === '二次函数' && n.cluster === '函数'));
  assert.ok(offRes.snapshot.nodes.some((n) => n.point === '一元二次方程' && n.cluster === '方程与不等式'));
  offlineDb.close();
  ok('无 AI 模型离线兜底：启发式专题归类与同题共现连边正常');

  // ---------------- 4. 完整 Fastify 应用 + 后台自动 AI 织网 + 教师调整保护 ----------------
  const db = openDatabase(join(tmp, 'main.sqlite'));
  const repo = new Repo(db);
  const app = await buildApp(repo, { logger: false, serveWeb: false, kgAutoWeaveDebounceMs: 40 });

  // 通过 Harness 设置接入本地假 AI 模型
  const addProv = await app.inject({
    method: 'PUT',
    url: '/api/settings/models/providers',
    payload: {
      name: 'Mock KG LLM',
      baseUrl: mockBaseUrl,
      apiKey: 'sk-mock-kg',
      models: ['mock-fast'],
    },
  });
  assert.equal(addProv.statusCode, 200);
  const provId = (addProv.json() as { provider: { id: string } }).provider.id;
  const setRoute = await app.inject({
    method: 'PUT',
    url: '/api/settings/models/routing',
    payload: {
      defaultSlot: { providerId: provId, model: 'mock-fast' },
      fastSlot: { providerId: provId, model: 'mock-fast' },
      reasoningSlot: { providerId: provId, model: 'mock-fast' },
    },
  });
  assert.equal(setRoute.statusCode, 200);

  // 4a. 手动新增知识点 → 立刻进入图谱 + 自动触发后台 AI 增量织网
  const up1 = await app.inject({
    method: 'POST',
    url: '/api/data/knowledge-library/upsert',
    payload: {
      points: ['一元一次方程', '一元二次方程'],
      subject: 'math',
      grade: '九年级',
      source: 'manual',
    },
  });
  assert.equal(up1.statusCode, 200);
  await waitForKnowledgeGraphWeave(repo, 'math');

  const g1 = (await app.inject({ method: 'GET', url: '/api/data/knowledge-graph?subject=math' })).json();
  assert.equal(g1.nodes.length, 2);
  assert.equal(g1.stats.pendingCount, 0, '后台 AI 自动织网后应全部标记为 linked');
  assert.equal(g1.edges.length, 1, 'AI 应自动建立「一元一次方程 -> 一元二次方程」前置边');
  assert.equal(g1.edges[0].relation, 'prerequisite');
  assert.equal(g1.edges[0].origin, 'ai');
  ok('手动新增知识点自动入图并触发后台 AI 增量织网');

  // 4b. 题库录入题目带出新知识点（二次函数、韦达定理） → 自动入图并增量连入已有图谱
  const bankPut = await app.inject({
    method: 'PUT',
    url: '/api/data/bank/bq_kg_1',
    payload: {
      id: 'bq_kg_1',
      origin: 'own',
      subject: 'math',
      grade: '九年级',
      type: '解答',
      difficulty: '中等',
      question: {
        stem: '已知抛物线 y = x^2 - 3x + 2 与 x 轴交于两点，求两根之和。',
        knowledgePoints: ['二次函数', '韦达定理'],
      },
    },
  });
  assert.equal(bankPut.statusCode, 200);
  await waitForKnowledgeGraphWeave(repo, 'math');

  const g2 = (await app.inject({ method: 'GET', url: '/api/data/knowledge-graph?subject=math' })).json();
  assert.equal(g2.nodes.length, 4);
  assert.equal(g2.stats.pendingCount, 0);
  assert.ok(g2.edges.length >= 3, `增量织网后应建立新节点与已有节点间的关系（当前 ${g2.edges.length}）`);
  const byPt = new Map<string, { id: string; x: number; y: number; cluster: string }>(
    g2.nodes.map((n: { point: string; id: string; x: number; y: number; cluster: string }) => [n.point, n]),
  );
  assert.equal(byPt.get('二次函数')?.cluster, '函数');
  assert.equal(byPt.get('韦达定理')?.cluster, '方程与不等式');
  ok('题库录题产生的新知识点自动进入图谱并由 AI 增量连入现有网络');

  // 4c. 教师手动调整：拖拽锁位、改专题、手动新增边、反转方向、改标签
  const quadId = byPt.get('二次函数')!.id;
  const linId = byPt.get('一元一次方程')!.id;
  const vietaId = byPt.get('韦达定理')!.id;

  const posRes = await app.inject({
    method: 'POST',
    url: '/api/data/knowledge-graph/positions',
    payload: { items: [{ id: quadId, x: 777, y: 333, pinnedPos: true }] },
  });
  assert.equal(posRes.statusCode, 200);

  const manualEdgeRes = await app.inject({
    method: 'POST',
    url: '/api/data/knowledge-graph/edges',
    payload: { fromId: linId, toId: quadId, relation: 'contrast', label: '一次与二次对比' },
  });
  assert.equal(manualEdgeRes.statusCode, 200);
  const manualEdgeId = (manualEdgeRes.json() as { edge: { id: string; origin: string } }).edge.id;
  assert.equal((manualEdgeRes.json() as { edge: { origin: string } }).edge.origin, 'manual');

  // 修改手动边为有向 prerequisite 并反转方向
  const patchEdgeRes = await app.inject({
    method: 'PATCH',
    url: `/api/data/knowledge-graph/edges/${manualEdgeId}`,
    payload: { relation: 'prerequisite', label: '教师自定义前置', reverse: true },
  });
  assert.equal(patchEdgeRes.statusCode, 200);
  const patchedEdge = (patchEdgeRes.json() as { edge: { fromId: string; toId: string; relation: string; label: string; origin: string } }).edge;
  assert.equal(patchedEdge.fromId, quadId);
  assert.equal(patchedEdge.toId, linId);
  assert.equal(patchedEdge.label, '教师自定义前置');
  assert.equal(patchedEdge.origin, 'manual');
  ok('教师手动拖拽锁位、手动建边、改关系类型、改标签与反转方向接口通过');

  // 4d. 执行「AI 重构图谱」→ 必须保留教师手动边与锁定节点坐标
  const rebuildRes = await app.inject({
    method: 'POST',
    url: '/api/knowledge/graph/build',
    payload: { subject: 'math', mode: 'rebuild' },
  });
  assert.equal(rebuildRes.statusCode, 200);
  const g3 = (rebuildRes.json() as { snapshot: { nodes: { id: string; x: number; y: number; pinnedPos: boolean }[]; edges: { id: string; origin: string; label: string }[] } }).snapshot;
  const quadAfter = g3.nodes.find((n) => n.id === quadId)!;
  assert.equal(quadAfter.x, 777, 'AI 重构必须保留锁定节点的 x 坐标');
  assert.equal(quadAfter.y, 333, 'AI 重构必须保留锁定节点的 y 坐标');
  assert.equal(quadAfter.pinnedPos, true);
  const manualAfter = g3.edges.find((e) => e.id === manualEdgeId);
  assert.ok(manualAfter, 'AI 重构必须保留教师手动边');
  assert.equal(manualAfter.origin, 'manual');
  assert.equal(manualAfter.label, '教师自定义前置');
  ok('AI 重构图谱严格保留教师手动边与锁定节点坐标');

  // 4e. 自动整理布局（释放锁位）
  const layoutRes = await app.inject({
    method: 'POST',
    url: '/api/data/knowledge-graph/layout',
    payload: { subject: 'math', respectPinned: false },
  });
  assert.equal(layoutRes.statusCode, 200);
  const g4 = layoutRes.json() as { nodes: { id: string; pinnedPos: boolean }[] };
  assert.equal(g4.nodes.every((n) => !n.pinnedPos), true, '一键整理布局后应释放位置锁定');
  ok('一键整理布局正常');

  // 4f. 合并撞重知识点 & 删除知识点：验证无悬空边、无自环
  const mergeRes = await app.inject({
    method: 'PATCH',
    url: `/api/data/knowledge-library/${vietaId}`,
    payload: { point: '一元二次方程' }, // 与已有节点撞重，触发合并
  });
  assert.equal(mergeRes.statusCode, 200);
  const g5 = (await app.inject({ method: 'GET', url: '/api/data/knowledge-graph?subject=math' })).json();
  assert.equal(g5.nodes.length, 3, '合并后节点数应减少 1');
  const ids5 = new Set(g5.nodes.map((n: { id: string }) => n.id));
  for (const e of g5.edges as { fromId: string; toId: string }[]) {
    assert.ok(ids5.has(e.fromId) && ids5.has(e.toId), '合并后不得存在悬空边');
    assert.notEqual(e.fromId, e.toId, '合并后不得产生自环边');
  }

  const delRes = await app.inject({ method: 'DELETE', url: `/api/data/knowledge-library/${quadId}` });
  assert.equal(delRes.statusCode, 200);
  const g6 = (await app.inject({ method: 'GET', url: '/api/data/knowledge-graph?subject=math' })).json();
  assert.equal(g6.nodes.length, 2);
  assert.equal(
    (g6.edges as { fromId: string; toId: string }[]).some((e) => e.fromId === quadId || e.toId === quadId),
    false,
    '删除知识点后必须级联清理其所有关联边',
  );
  ok('知识点合并与删除时图谱节点与关系边同步迁移/级联清理');

  assert.ok(aiCalls.length >= 3, `应触发至少 3 次 AI 织网/重构调用（实际 ${aiCalls.length}）`);
  await app.close();
  db.close();
  console.log(`\ncheck:kg 全部通过（${stepNo} 项）`);
} finally {
  setActiveHarnessStore(null);
  mockServer.close();
  rmSync(tmp, { recursive: true, force: true });
}
