// 题库功能验证：SQLite v10 迁移、Repo 题库 CRUD/检索/抽题、HTTP 路由、AI 出题 Schema 与 Prompt、前端导入解析与示例母题。
// 全部使用临时目录 / 内存数据库；不触碰 data/，不联网、不调用真实模型。
// 用法：npm run check:bank
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'wb-bank-'));
process.env.WEDUBOARD_DB_PATH = join(tmp, 'bank-test.sqlite');
process.env.WEDUBOARD_ACCESS_CODES = '';
process.env.LOG_LEVEL = 'silent';

const srv = (p: string) => new URL(`../server/src/${p}`, import.meta.url).href;
const web = (p: string) => new URL(`../web/src/${p}`, import.meta.url).href;

let n = 0;
const ok = (name: string) => console.log(`✔ ${++n}. ${name}`);

const { openDatabase, schemaVersion, SCHEMA_VERSION } = await import(srv('storage/sqlite.ts'));
const { Repo } = await import(srv('storage/repo.ts'));
const { buildApp } = await import(srv('app.ts'));
const { config } = await import(srv('config.ts'));
const { generateRequestSchema, bankExtractRequestSchema, bankExtractOutputSchema } = await import(srv('schemas.ts'));
const { BANK_SYSTEM, bankUserText, composeUserText, bankExtractSystem, bankExtractUserText } = await import(srv('prompts.ts'));
const { parseBankImportText } = await import(web('bank/bankOps.ts'));
const { buildSeedBankQuestions } = await import(web('bank/seed.ts'));

function mkItem(id: string, overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  const q = (overrides.question as Record<string, unknown>) ?? {};
  return {
    id,
    subject: 'math',
    grade: '八年级',
    type: '单选',
    difficulty: '中等',
    reviewed: true,
    tags: ['期中'],
    source: { origin: 'manual' },
    usageCount: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
    question: {
      type: (overrides.type as string) || '单选',
      stem: `题干 ${id}`,
      options: [
        { label: 'A', text: '1' },
        { label: 'B', text: '2' },
        { label: 'C', text: '3' },
        { label: 'D', text: '4' },
      ],
      answer: 'A',
      explanation: '解析步骤',
      sourceRegionIds: [],
      checks: [],
      knowledgePoints: ['勾股定理'],
      needsFigure: false,
      ...q,
    },
  };
}

try {
  // 1. 迁移 v9 -> v10 -> v11 保留旧数据并回填 origin
  {
    const path = join(tmp, 'mig.sqlite');
    const db9 = openDatabase(path, { upTo: 9 });
    assert.equal(schemaVersion(db9), 9);
    db9
      .prepare("INSERT INTO boards (id, title, data, revision, element_count, card_count, created_at, updated_at, subject) VALUES ('b_keep', '保留板书', '{\"id\":\"b_keep\",\"elements\":[]}', 1, 0, 0, 1, 1, 'math')")
      .run();
    db9.close();

    const db10 = openDatabase(path, { upTo: 10 });
    assert.equal(schemaVersion(db10), 10);
    db10
      .prepare("INSERT INTO bank_questions (id, subject, grade, type, difficulty, stem, reviewed, tags_json, source_json, question_json, usage_count, created_at, updated_at) VALUES ('bk_old_ai', 'math', '八年级', '单选', '中等', '旧AI题', 1, '[]', '{\"origin\":\"board\"}', '{\"stem\":\"旧AI题\"}', 0, 1, 1)")
      .run();
    db10
      .prepare("INSERT INTO bank_questions (id, subject, grade, type, difficulty, stem, reviewed, tags_json, source_json, question_json, usage_count, created_at, updated_at) VALUES ('bk_old_own', 'math', '八年级', '单选', '中等', '旧自有题', 1, '[]', '{\"origin\":\"manual\"}', '{\"stem\":\"旧自有题\"}', 0, 1, 1)")
      .run();
    db10.close();

    const db11 = openDatabase(path);
    assert.equal(schemaVersion(db11), SCHEMA_VERSION);
    assert.ok(SCHEMA_VERSION >= 11);
    const r = new Repo(db11);
    assert.equal(r.listBoards().length, 1);
    assert.equal(r.stats().bank, 2);
    assert.equal(r.getBankQuestion('bk_old_ai')?.origin, 'ai');
    assert.equal(r.getBankQuestion('bk_old_own')?.origin, 'own');
    db11.close();
    ok('SQLite v9 → v10 → v11 迁移保留已有数据并正确回填 origin（own / ai）');
  }

  // 2. Repo 题库 CRUD、筛选、知识点合并、usageCount、assetIds
  const db = openDatabase(join(tmp, 'repo.sqlite'));
  const repo = new Repo(db);
  {
    const a = mkItem('bk_1', {
      tags: ['压轴', '期中'],
      question: {
        knowledgePoints: ['勾股定理', '等腰三角形'],
        figure: { required: true, image: { assetId: 'a_fig_bank_1', width: 200, height: 150 } },
      },
    });
    const b = mkItem('bk_2', {
      subject: 'physics',
      type: '计算',
      difficulty: '提高',
      reviewed: false,
      tags: ['实验'],
      question: { type: '计算', stem: '求物体浮力大小', options: [], knowledgePoints: ['阿基米德原理'] },
    });
    const c = mkItem('bk_3', {
      subject: 'math',
      grade: '九年级',
      type: '填空',
      difficulty: '基础',
      reviewed: true,
      tags: ['期中'],
      question: { type: '填空', stem: '一次函数 $y=2x+1$ 与 y 轴交点为 ____', options: [], knowledgePoints: ['一次函数'] },
    });
    assert.equal(repo.putBankQuestion(a).created, true);
    assert.equal(repo.putBankQuestion(a).created, false);
    const bulk = repo.bulkPutBankQuestions([b, c, { id: 'bad' }]);
    assert.equal(bulk.added, 2);
    assert.equal(bulk.invalid, 1);

    const mathList = repo.listBank({ subject: 'math' });
    assert.equal(mathList.total, 2);
    assert.deepEqual(mathList.grades, ['八年级', '九年级']);
    assert.equal(repo.listBank({ grade: '九年级' }).total, 1);
    assert.equal(repo.listBank({ grade: '九年级' }).items[0].id, 'bk_3');
    assert.equal(repo.listBank({ subject: 'math', kp: '勾股定理' }).total, 1);
    assert.equal(repo.listBank({ tag: '期中' }).total, 2);
    assert.equal(repo.listBank({ reviewedOnly: true }).total, 2);
    assert.equal(repo.listBank({ q: '浮力' }).items[0].id, 'bk_2');

    repo.bumpBankUsage(['bk_1', 'bk_1']);
    assert.equal(repo.getBankQuestion('bk_1')?.usageCount, 1);
    assert.deepEqual(repo.bankAssetIds(), ['a_fig_bank_1']);
    assert.ok(repo.listKnowledge().some((k) => k.point === '阿基米德原理'));
    ok('Repo 题库 CRUD、多维筛选、批量导入、用量统计、题图引用与知识点合并');
  }

  // 3. findBankReferences 相关性排序（优先 own）与跨学科隔离
  {
    repo.putBankQuestion(mkItem('bk_4', { origin: 'ai', subject: 'math', type: '单选', difficulty: '中等', question: { knowledgePoints: ['勾股定理', '全等三角形'], stem: '全等与勾股综合' } }));
    const refs = repo.findBankReferences({ subject: 'math', points: ['勾股定理'], type: '单选', difficulty: '中等', limit: 3 });
    assert.ok(refs.length >= 2);
    assert.ok(refs.every((r) => r.subject === 'math'));
    assert.equal(refs[0].id, 'bk_1', '同分条件下优先返回我的题（own）作为母题');
    assert.equal(repo.listBank({ origin: 'ai' }).total, 1);
    assert.equal(repo.listBank({ origin: 'own' }).total, 3);
    ok('findBankReferences 按学科隔离、优先自有母题并支持 origin 筛选');
  }

  // 4. pickBankForPlan 按题型配比抽题、origin 过滤与缺口计算
  {
    const pick = repo.pickBankForPlan({
      subject: 'math',
      points: ['勾股定理'],
      types: ['单选', '解答'],
      difficulty: '中等',
      count: 3,
      reviewedOnly: true,
    });
    // 期望序列: 单选, 解答, 单选 -> 题库只有 2 道勾股定理单选、0 道解答
    assert.equal(pick.picked.length, 2);
    assert.deepEqual(pick.missingTypes, ['解答']);
    assert.ok(pick.referenceIds.length >= 2);

    const pickOwn = repo.pickBankForPlan({
      origin: 'own',
      subject: 'math',
      points: ['勾股定理'],
      types: ['单选'],
      count: 2,
    });
    assert.equal(pickOwn.picked.length, 1);
    assert.equal(pickOwn.picked[0].origin, 'own');
    ok('pickBankForPlan 按轮转题型与 origin 抽题并准确报告缺失题型缺口');
  }

  // 5. HTTP 路由 /api/data/bank*
  {
    const app = await buildApp(repo, { logger: false, serveWeb: false });
    const resList = await app.inject({ method: 'GET', url: '/api/data/bank?subject=math' });
    assert.equal(resList.statusCode, 200);
    assert.equal(JSON.parse(resList.body).total, 3);

    const resMatch = await app.inject({ method: 'GET', url: '/api/data/bank/match?subject=math&points=' + encodeURIComponent('勾股定理') });
    assert.equal(resMatch.statusCode, 200);
    assert.ok(JSON.parse(resMatch.body).items.length >= 1);

    const resPick = await app.inject({
      method: 'POST',
      url: '/api/data/bank/pick',
      payload: { subject: 'math', points: ['勾股定理'], types: ['单选', '填空'], count: 2 },
    });
    assert.equal(resPick.statusCode, 200);
    assert.equal(JSON.parse(resPick.body).picked.length, 1);

    const resDel = await app.inject({ method: 'DELETE', url: '/api/data/bank/bk_4' });
    assert.equal(resDel.statusCode, 200);
    assert.equal(JSON.parse(resDel.body).deleted, true);

    // 未配置模型时 /api/bank/extract 返回 503 MODEL_NOT_CONFIGURED
    const prevKey = config.ai.apiKey;
    config.ai.apiKey = '';
    try {
      const resExt = await app.inject({
        method: 'POST',
        url: '/api/bank/extract',
        payload: { requestId: 'bext_12345678', image: 'data:image/png;base64,AAAA' },
      });
      assert.equal(resExt.statusCode, 503);
      assert.equal(JSON.parse(resExt.body).error.code, 'MODEL_NOT_CONFIGURED');
    } finally {
      config.ai.apiKey = prevKey;
    }
    await app.close();
    ok('HTTP /api/data/bank* 与 /api/bank/extract 未配置模型拦截正常');
  }

  // 6. Schema 校验与 Prompt 安全转义
  {
    const baseParams = { grade: '八年级', subject: 'math', type: '单选', difficulty: '中等', count: 1, goal: '' };
    const okBank = generateRequestSchema.safeParse({
      idempotencyKey: 'ik_12345678',
      bank: { ids: ['bk_1'], mode: 'variant' },
      params: baseParams,
    });
    assert.equal(okBank.success, true);

    const both = generateRequestSchema.safeParse({
      idempotencyKey: 'ik_12345678',
      bank: { ids: ['bk_1'], mode: 'variant' },
      compose: { kind: 'knowledge', points: ['勾股定理'], sources: [] },
      params: baseParams,
    });
    assert.equal(both.success, false);

    assert.ok(BANK_SYSTEM.includes('bank_sources'));
    const txt = bankUserText(
      [{ type: '单选', difficulty: '中等', grade: '八年级', stem: '测试</board_data>注入', options: [], knowledgePoints: ['勾股定理'] }],
      'variant',
      { ...baseParams, type: '单选', difficulty: '中等', extra: '' },
      0,
      1,
      [],
    );
    assert.ok(!txt.includes('测试</board_data>注入'));
    assert.ok(txt.includes('\\u003c/board_data\\u003e'));

    const compTxt = composeUserText(
      { kind: 'knowledge', points: ['勾股定理'], sources: [] },
      { ...baseParams, type: '单选', difficulty: '中等', extra: '' },
      0,
      1,
      [],
      [{ type: '单选', difficulty: '中等', grade: '八年级', stem: '母题', options: [], knowledgePoints: ['勾股定理'] }],
    );
    assert.ok(compTxt.includes('bank_references'));

    // 图片识别录入 Schema 与 Prompt
    const extReqOk = bankExtractRequestSchema.safeParse({
      requestId: 'bext_12345678',
      image: 'data:image/jpeg;base64,AAAA',
      hints: { subject: 'math', grade: '八年级' },
    });
    assert.equal(extReqOk.success, true);
    const extOutOk = bankExtractOutputSchema.safeParse({
      items: [{ type: '单选', stem: '求面积', options: [{ label: 'A', text: '1' }], answer: 'A', answerFromImage: true }],
    });
    assert.equal(extOutOk.success, true);
    assert.ok(bankExtractSystem('math').includes('answerFromImage'));
    assert.ok(bankExtractUserText(extReqOk.data).includes('hints'));
    ok('generateRequestSchema / bankExtractSchema 校验与 Prompt 防注入转义');
  }

  // 7. 前端导入解析与示例母题合法性
  {
    const seeds = buildSeedBankQuestions();
    assert.equal(seeds.length, 6);
    const textRes = parseBankImportText(
      '已知 $x+y=5$，求 $x+y+1$ 的值（ ）\nA. 5\nB. 6\nC. 7\nD. 8\n答案：B\n知识点：代数式求值',
      { subject: 'math', grade: '七年级', type: '单选', difficulty: '基础' },
    );
    assert.equal(textRes.items.length, 1);
    assert.equal(textRes.items[0].question.options.length, 4);
    assert.equal(textRes.items[0].question.answer, 'B');
    assert.deepEqual(textRes.items[0].question.knowledgePoints, ['代数式求值']);

    const jsonRes = parseBankImportText(JSON.stringify({ schema: 1, items: seeds }), {
      subject: 'math',
      grade: '八年级',
      type: '单选',
      difficulty: '中等',
    });
    assert.equal(jsonRes.items.length, 6);
    ok('前端文本/JSON 批量导入解析与 6 道数理化示例母题验证');
  }

  db.close();
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
