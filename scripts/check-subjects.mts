// 学科（数学 / 物理 / 化学）的纯逻辑验证：学科配置与参数、板书学科推断、单位与有效数字、化学式与配平、
// 化学式排版与 mhchem 渲染、学科提示词与服务端校验、物理/化学图元的校验与渲染、组卷默认值。
// Node 下运行；不启动浏览器、不调用模型、不联网。用法：npm run check:subjects
import assert from 'node:assert/strict';
const src = (p: string) => new URL(`../web/src/${p}`, import.meta.url).href;
const srv = (p: string) => new URL(`../server/src/${p}`, import.meta.url).href;
let n = 0;
const ok = (name: string) => console.log(`✔ ${++n}. ${name}`);

const S = await import(src('subjects/subjects.ts'));
const U = await import(src('subjects/units.ts'));
const C = await import(src('subjects/chem.ts'));

// ====================== 学科配置 ======================
{
  assert.deepEqual([...S.SUBJECT_IDS], ['math', 'physics', 'chemistry']);
  for (const id of S.SUBJECT_IDS) {
    const c = S.SUBJECTS[id];
    assert.equal(c.id, id);
    assert.ok(c.types.length >= 3 && c.types.every((t: string) => S.QUESTION_TYPES.includes(t)), `${id}：题型都在总表里`);
    assert.ok(c.defaultTypes.every((t: string) => c.types.includes(t)), `${id}：默认题型可用`);
    assert.ok(c.stepScored.every((t: string) => c.types.includes(t)), `${id}：分步给分题型可用`);
    assert.ok(c.recognize && c.generate && c.figureHint, `${id}：识别 / 命题 / 作图提示都有`);
    for (const t of Object.keys(c.typeGuide)) assert.ok(c.types.includes(t), `${id}：题型说明 ${t} 是本学科题型`);
  }
  assert.deepEqual([...S.SUBJECTS.physics.types], ['单选', '多选', '填空', '实验', '计算']);
  assert.deepEqual([...S.SUBJECTS.chemistry.types], ['单选', '填空', '推断', '实验探究', '计算']);
  assert.ok(S.QUESTION_TYPES.indexOf('实验') < S.QUESTION_TYPES.indexOf('计算') && S.QUESTION_TYPES.indexOf('推断') < S.QUESTION_TYPES.indexOf('实验探究'), '试卷分节顺序：实验在计算前，推断在实验探究前');
  assert.deepEqual(['数学', '高中物理', '化学', 'physics', '', undefined, '语文'].map(S.subjectFromText), ['math', 'physics', 'chemistry', 'physics', null, null, null]);
  assert.equal(S.subjectOf('语文'), 'math', '认不出 → 数学');
  assert.deepEqual(S.typesForSubject(['单选', '解答'], 'physics'), ['单选'], '物理没有解答题：去掉');
  assert.deepEqual(S.typesForSubject(['判断'], 'chemistry'), ['单选'], '一个都不剩 → 学科默认');
  // 参数按学科调整
  const base = { grade: '八年级', subject: '数学', type: '解答', types: ['单选', '解答'], difficulty: '中等', count: 3, goal: '' };
  const ph = S.paramsForSubject(base, 'physics');
  assert.deepEqual([ph.subject, ph.type, ph.types, ph.g], ['物理', '单选', ['单选'], 10]);
  assert.equal(S.paramsForSubject({ ...ph, g: 9.8 }, 'physics').g, 9.8, '保留老师选的 g');
  assert.equal('g' in S.paramsForSubject(ph, 'chemistry'), false, '非物理去掉 g');
  assert.equal(S.paramsForSubject({ ...base, subject: '高中物理' }, 'physics').subject, '高中物理', '同学科的自定义写法保留');
  assert.equal(S.paramsForSubject(base, 'math').subject, '数学');
  // 板书学科推断：存了就用；旧板书按题卡参数多数；没有 → 数学
  assert.equal(S.inferBoardSubject({ subject: 'chemistry' }), 'chemistry');
  assert.equal(S.inferBoardSubject({ subject: 'bogus', cards: [] }), 'math');
  const card = (subject: string) => ({ gen: { params: { subject } } });
  assert.equal(S.inferBoardSubject({ cards: [card('物理'), card('高中物理'), card('数学'), { source: { params: { subject: '化学' } } }] }), 'physics');
  assert.equal(S.inferBoardSubject(null), 'math');
  const ST = await import(src('persistence/startup.ts'));
  assert.equal(ST.normalizeBoard({ id: 'b1', elements: [], cards: [] }).subject, 'math', '旧板书默认数学');
  assert.equal(ST.normalizeBoard({ id: 'b1', elements: [], cards: [], subject: 'physics' }).subject, 'physics');
  // 分步给分
  assert.deepEqual(S.stepScores('由 F=ma 得（2分）…代入（2分）…所以 a=2 m/s²【1分】(3分)'), [2, 2, 1, 3]);
  assert.equal(S.stepScoreTotal('没有标记'), null);
  assert.equal(S.stepScoreTotal('（1.5分）（2分）'), 3.5);
  ok('学科配置：三科题型/默认题型/分步给分题型自洽、分节顺序；学科名识别；参数按学科调整（题型收窄、g、学科名）；旧板书学科推断与默认；分步给分解析');
}

// ====================== 单位与有效数字 ======================
{
  const dim = (u: string) => U.parseUnit(u)?.dim;
  assert.deepEqual(dim('m/s²'), [1, 0, -2, 0, 0, 0]);
  assert.deepEqual(dim('m/s^2'), dim('m·s⁻²'));
  assert.deepEqual(dim('N/kg'), dim('m/s^2'), 'N/kg 与 m/s² 同量纲');
  assert.deepEqual(dim('kg·m/s'), [1, 1, -1, 0, 0, 0]);
  assert.deepEqual(dim('J/(kg·℃)'), [2, 0, -2, 0, -1, 0]);
  assert.deepEqual(dim('Ω·m'), [3, 1, -3, -2, 0, 0]);
  assert.ok(U.sameDim(dim('V')!, dim('W/A')!), 'V = W/A');
  assert.ok(U.sameDim(dim('kW·h')!, dim('J')!));
  assert.ok(Math.abs(U.parseUnit('km/h')!.f - 1 / 3.6) < 1e-12);
  assert.ok(Math.abs(U.parseUnit('g/cm^3')!.f - 1000) < 1e-9);
  assert.equal(U.parseUnit('μF')!.f, 1e-6);
  for (const bad of ['倍', 'xyz', 'm//s', '']) assert.equal(U.parseUnit(bad), null, `「${bad}」不是单位`);
  assert.equal(U.parseNumber('2.5×10³'), 2500);
  assert.equal(U.parseNumber('3.0×10^{8}'), 3e8);
  assert.equal(U.parseNumber('1.2e-3'), 0.0012);
  assert.equal(U.parseNumber('−4'), -4);
  assert.deepEqual(['2.50', '0.0030', '1500', '3.0×10^8', '0', '12'].map((x) => U.sigFigs(x)), [
    { n: 3, ambiguous: false },
    { n: 2, ambiguous: false },
    { n: 4, ambiguous: true },
    { n: 2, ambiguous: false },
    { n: 1, ambiguous: false },
    { n: 2, ambiguous: false },
  ]);
  const qs = U.extractQuantities('质量为 2.0 kg 的物体以 $3.0\\ \\mathrm{m/s}$ 运动，F_1 = 5 N，(1) 求加速度 a，取 $g=10\\ \\mathrm{m/s^2}$');
  assert.deepEqual(qs.map((q: { raw: string }) => q.raw), ['2.0 kg', '3.0 m/s', '5 N', '10 m/s^2'], '下标 F_1 与编号 (1) 不算物理量；LaTeX 单位能读出');
  // 答案检查
  const iss = (stem: string, ans: string) => U.physicsAnswerIssues(stem, ans).map((i: { severity: string }) => i.severity);
  assert.deepEqual(iss('质量 2.0 kg，速度 3.0 m/s', '(1) 6 m/s²；(2) 9.0 J'), [], '带单位、有效数字合理');
  assert.deepEqual(iss('质量 2.0 kg', '(1) 6；(2) 9.0 J'), ['error'], '缺单位');
  assert.deepEqual(iss('质量 2.0 kg', '是原来的 2 倍；比值 1:2'), [], '倍数、比值不要求单位');
  assert.deepEqual(iss('质量 2.0 kg，速度 3.0 m/s', 'v = 4.12345 m/s'), ['warn'], '有效数字过多只提醒');
  assert.equal(U.gMismatch('取 g = 9.8 m/s²', 10)?.includes('不一致'), true);
  assert.equal(U.gMismatch('取 g = 10 N/kg', 10), null);
  assert.equal(U.gMismatch('取 g = 9.8', undefined), null);
  assert.equal(U.normalizeUnitsText('m2 = 3 Kg，v = 2 m/s2，面积 4 m2，R = 5 ohm'), 'm2 = 3 kg，v = 2 m/s²，面积 4 m²，R = 5 Ω', '只改数值后的单位，不动物理量 m2');
  ok('单位：量纲与换算（复合单位、括号、上标、词头、kW·h）、非单位拒绝；数值（科学计数法）与有效数字（含歧义的整数末尾 0）；从 LaTeX 文字提取物理量；答案缺单位为错误、倍数比值豁免、有效数字偏差提醒；g 不一致；识别单位写法规范化');
}

// ====================== 化学式与配平 ======================
{
  assert.deepEqual(C.parseFormula('Ca(OH)2'), { atoms: { Ca: 1, O: 2, H: 2 }, charge: 0 });
  assert.deepEqual(C.parseFormula('CuSO4·5H2O').atoms, { Cu: 1, S: 1, O: 9, H: 10 });
  assert.deepEqual(C.parseFormula('SO4^2-'), { atoms: { S: 1, O: 4 }, charge: -2 });
  assert.deepEqual(C.parseFormula('[Cu(NH3)4]^{2+}'), { atoms: { Cu: 1, N: 4, H: 12 }, charge: 2 });
  assert.equal(C.parseFormula('e-').electron, true);
  assert.deepEqual(C.parseFormula('CO').atoms, { C: 1, O: 1 }, 'CO 是碳和氧');
  assert.deepEqual(C.parseFormula('Co').atoms, { Co: 1 }, 'Co 是钴');
  for (const bad of ['Xy2', 'Ca(OH2', 'h2o', '']) assert.throws(() => C.parseFormula(bad), C.ChemError, bad);
  assert.equal(C.ELEMENTS.length, 118);
  const bal = (e: string) => C.balanceIssues(C.parseEquation(e));
  assert.deepEqual(bal('2H2 + O2 ->[点燃] 2H2O'), []);
  assert.deepEqual(bal('H2 + O2 -> H2O'), ['O 原子左边 2 个、右边 1 个']);
  assert.deepEqual(bal('CaCO3 + 2HCl -> CaCl2 + H2O + CO2 ^'), [], '气体符号');
  assert.deepEqual(bal('Ba^2+ + SO4^2- -> BaSO4 v'), [], '离子方程式');
  assert.deepEqual(bal('Fe^3+ + Cu -> Fe^2+ + Cu^2+'), ['电荷左边 3+、右边 4+'], '电荷守恒');
  assert.deepEqual(bal('2Fe^3+ + Cu -> 2Fe^2+ + Cu^2+'), []);
  assert.deepEqual(bal('Cu^2+ + 2e- -> Cu'), [], '电极反应');
  assert.deepEqual(bal('CuSO4·5H2O ->[\\Delta] CuSO4 + 5H2O'), [], '结晶水');
  assert.deepEqual(bal('C6H12O6 + 6O2 -> 6CO2 + 6H2O'), []);
  assert.deepEqual(bal('1/2N2 + 3/2H2 -> NH3'), [], '分数系数');
  const eq = C.parseEquation('N2 + 3H2 <=>[高温高压][催化剂] 2NH3');
  assert.deepEqual([eq.arrow, eq.conditions, eq.right[0].coef], ['<=>', ['高温高压', '催化剂'], 2]);
  assert.throws(() => C.parseEquation('H2O'), C.ChemError);
  // 题目文字里的问题
  assert.deepEqual(C.findCe('甲 $\\ce{H2O}$ 乙 $\\ce{SO4^{2-}}$'), ['H2O', 'SO4^{2-}'], '嵌套花括号');
  const issues = C.chemTextIssues('反应 $\\ce{2H2 + O2 ->[点燃] 2H2O}$ 与 $\\ce{Fe + O2 -> Fe3O4}$，$\\ce{Xy2}$，$\\ce{(浓)}$，$\\ce{2KClO3 ->[MnO2][\\Delta] 2KCl + 3O2 ^}$');
  assert.equal(issues.length, 2);
  assert.match(issues[0], /Fe3O4.*未配平/);
  assert.match(issues[1], /Xy.*不是元素符号/);
  // 相对分子质量
  assert.equal(C.molarMass('CaCO3'), 100);
  assert.equal(C.molarMass('CuSO4·5H2O'), 250);
  assert.equal(C.molarMass('Ca(OH)2'), 74);
  assert.equal(C.molarMass('UF6'), null, '表外元素');
  assert.equal(C.relativeMassLine(['CaCO3', 'HCl']), '可能用到的相对原子质量：H-1 C-12 O-16 Cl-35.5 Ca-40');
  ok('化学：化学式（括号、结晶水、电荷、络离子、电子、周期表校验、CO/Co）；方程式（条件、可逆、气体/沉淀、分数系数）；原子与电荷守恒；从 \\ce{} 中找出未配平与假元素、跳过文字片段；相对分子质量与相对原子质量行');
}

// ====================== 化学式排版、mhchem、识别纠错 ======================
{
  const runs = (s: string) => C.chemRuns(s).map((r: { text: string; kind: string }) => `${r.kind}:${r.text}`);
  assert.deepEqual(runs('CH3'), ['n:CH', 'sub:3']);
  assert.deepEqual(runs('SO4^2-'), ['n:SO', 'sub:4', 'sup:2-']);
  assert.deepEqual(runs('2H2O'), ['n:2H', 'sub:2', 'n:O'], '系数不是下标');
  assert.deepEqual(runs('C12H22O11'), ['n:C', 'sub:12', 'n:H', 'sub:22', 'n:O', 'sub:11']);
  assert.deepEqual(runs('Ca(OH)2'), ['n:Ca(OH)', 'sub:2']);
  // 裸写化学式 → $\ce{}$；已在公式里的不动；点名、编号、代数式不误包
  assert.equal(C.wrapBareFormulas('向 CaCO3 中加入稀 HCl，生成 CO2 气体。'), '向 $\\ce{CaCO3}$ 中加入稀 $\\ce{HCl}$，生成 $\\ce{CO2}$ 气体。');
  assert.equal(C.wrapBareFormulas('反应 2H2 + O2 = 2H2O 放热'), '反应 $\\ce{2H2 + O2 -> 2H2O}$ 放热');
  assert.equal(C.wrapBareFormulas('2KMnO4 =△= K2MnO4 + MnO2 + O2'), '$\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2}$');
  assert.equal(C.wrapBareFormulas('2H2 + O2 ==点燃== 2H2O'), '$\\ce{2H2 + O2 ->[点燃] 2H2O}$');
  assert.equal(C.wrapBareFormulas('已有 $\\ce{H2O}$ 和 Fe2O3'), '已有 $\\ce{H2O}$ 和 $\\ce{Fe2O3}$');
  assert.equal(C.wrapBareFormulas('x2 + 3 = 5，P2 点，Na 元素，$x^2$'), 'x2 + 3 = 5，P2 点，Na 元素，$x^2$');
  assert.equal(C.wrapBareFormulas('KAl(SO4)2·12H2O 晶体'), '$\\ce{KAl(SO4)2·12H2O}$ 晶体');
  // 识别纠错：只按常见物质表
  assert.equal(C.normalizeChemText('生成 H20 和 C02，$\\ce{co2 + H20}$'), '生成 H2O 和 CO2，$\\ce{CO2 + H2O}$');
  assert.equal(C.normalizeChemText('C60 与 B2 不变'), 'C60 与 B2 不变', '表外的不乱改');
  const N = await import(srv('shared/normalize.ts'));
  assert.equal(N.normalizeRecognized('化学', 'H20'), 'H2O');
  assert.equal(N.normalizeRecognized('物理', 'a = 2 m/s2'), 'a = 2 m/s²');
  assert.equal(N.normalizeRecognized('数学', 'H20'), 'H20', '数学不做化学纠错');
  // mhchem 经题卡与 PDF 共用的渲染函数
  const M = await import(src('ui/math.ts'));
  for (const t of ['$\\ce{2H2 + O2 ->[点燃] 2H2O}$', '$\\ce{SO4^2-}$', '$\\ce{CaCO3 v}$', '$\\ce{N2 + 3H2 <=>[催化剂][高温高压] 2NH3}$', '$\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}$']) {
    const html = M.renderMathHtml(t);
    assert.ok(html.includes('katex') && !html.includes('katex-error'), `mhchem 渲染：${t}`);
  }
  assert.ok(M.renderMathHtml('$\\ce{H2O}$').includes('msupsub') || M.renderMathHtml('$\\ce{H2O}$').includes('vlist'), '下标排版');
  ok('化学排版：标签上下标（系数不下标）；裸写化学式/方程式自动包成 \\ce{}（不误包点名与代数式）；识别中 0/O 与大小写纠错只按常见物质表；mhchem 在题卡/PDF 渲染器中可用（条件、可逆、状态符号、电荷）');
}

// ====================== 学科提示词与服务端校验 ======================
{
  const P = await import(srv('prompts.ts'));
  const SC = await import(srv('schemas.ts'));
  assert.match(P.recognizeSystem('物理'), /中学物理教研助手/);
  assert.match(P.recognizeSystem('化学'), /\\ce\{/);
  assert.match(P.recognizeSystem(undefined), /中学数学教研助手/);
  assert.equal(P.RECOGNIZE_SYSTEM.includes('【学科'), false, '数学底稿常量不变（旧接口）');
  const gen = P.withSubjectGenerate(P.GENERATE_SYSTEM, { subject: '物理', type: '计算', types: ['单选', '计算'], g: 9.8 });
  assert.match(gen, /中学物理命题教师/);
  assert.match(gen, /g = 9\.8/);
  assert.match(gen, /计算题：已知量与所求量都带单位/);
  assert.ok(gen.indexOf('【学科：物理】') < gen.indexOf('knowledgePoints：本题'), '学科段落在输出字段说明之前');
  const chemGen = P.withSubjectGenerate(P.COMPOSE_SYSTEM, { subject: '化学', type: '推断', types: ['推断'] });
  assert.match(chemGen, /中学化学命题教师/);
  assert.match(chemGen, /推断题/);
  assert.match(chemGen, /配平/);
  assert.match(P.figureSystem('化学'), /apparatus/);
  assert.match(P.figureSystem('物理'), /受力分析/);
  assert.match(P.FIGURE_DSL, /"type":"molecule"/);
  assert.match(P.selfCheckSystem('化学'), /中学化学审题教师/);
  // 校验
  const q = (o: Record<string, unknown>) => SC.questionOutputSchema.parse({ type: '计算', stem: '质量为 2.0 kg 的物体…取 g = 10 m/s²', answer: '20 N', explanation: '由 G=mg（2分）得 G=20 N（2分）', knowledgePoints: ['重力'], ...o });
  const shape = (x: unknown, type: string, ctx: Record<string, unknown>) => SC.checkQuestionShape(x, type, ctx) as string[];
  assert.deepEqual(shape(q({}), '计算', { subject: '物理', g: 10 }), []);
  assert.ok(shape(q({ answer: '20' }), '计算', { subject: '物理', g: 10 }).some((e) => /缺少单位/.test(e)), '物理计算缺单位 → 修正');
  assert.ok(shape(q({ explanation: '直接算出' }), '计算', { subject: '物理' }).some((e) => /（n分）/.test(e)), '计算题要分步给分');
  assert.ok(shape(q({}), '计算', { subject: '物理', g: 9.8 }).some((e) => /g 取 10/.test(e)), 'g 与参数不一致');
  const soft = q({ answer: '20' });
  assert.deepEqual(shape(soft, '计算', { subject: '物理', soft: true }), [], '最后一次尝试：学科问题不丢题');
  assert.ok(soft.checks.some((c: { message: string }) => /学科校验.*缺少单位/.test(c.message)), '而是写进 checks 提醒老师');
  assert.deepEqual(shape(q({ answer: '20' }), '计算', {}), [], '旧调用（无学科）不加学科校验');
  // 数学解答题分步给分
  const mq = SC.questionOutputSchema.parse({ type: '解答', stem: '解方程', answer: 'x=1', explanation: '移项得…', knowledgePoints: ['一元一次方程'] });
  assert.ok(shape(mq, '解答', { subject: '数学' }).some((e) => /（n分）/.test(e)));
  // 化学
  const cq = (o: Record<string, unknown>) =>
    SC.questionOutputSchema.parse({ type: '计算', stem: '高温煅烧 10 g CaCO3，可得 CO2 多少克？可能用到的相对原子质量：C-12 O-16 Ca-40', answer: '4.4 g', explanation: '设生成 CO2 的质量为 x（1分）\nCaCO3 =高温= CaO + CO2（2分）\n100/44 = 10 g/x（1分）', knowledgePoints: ['化学方程式的计算'], ...o });
  const c1 = cq({});
  assert.deepEqual(shape(c1, '计算', { subject: '化学' }), []);
  assert.ok(c1.stem.includes('$\\ce{CaCO3}$') && c1.explanation.includes('$\\ce{CaCO3 ->[高温] CaO + CO2}$'), '裸写化学式与「=高温=」方程式被包成 \\ce{}');
  assert.ok(shape(cq({ explanation: 'CaCO3 =高温= CaO + O2（2分）（2分）' }), '计算', { subject: '化学' }).some((e) => /未配平/.test(e)), '教材写法的方程式同样做配平检查');
  assert.ok(shape(cq({ explanation: '$\\ce{CaCO3 -> CaO + O2}$（2分）（2分）' }), '计算', { subject: '化学' }).some((e) => /未配平/.test(e)), '方程式不配平 → 修正');
  assert.ok(shape(cq({ stem: '高温煅烧 10 g $\\ce{CaCO3}$，可得多少克 $\\ce{CO2}$？' }), '计算', { subject: '化学' }).some((e) => /相对原子质量/.test(e)), '化学计算题要给相对原子质量');
  // 参数：g 只能 9.8 / 10；题型总表含新题型
  const params = { grade: '高一', subject: '物理', type: '计算', difficulty: '中等', count: 1, goal: '' };
  assert.equal(SC.paramsSchema.safeParse({ ...params, g: 9.8 }).success, true);
  assert.equal(SC.paramsSchema.safeParse({ ...params, g: 9.81 }).success, false);
  assert.equal(SC.paramsSchema.safeParse({ ...params, type: '实验探究' }).success, true);
  ok('学科提示词：识别/命题/继续出题/综合题/作图/自检按学科换角色并插入学科段落（g、题型说明、书写规范），数学底稿常量不变；服务端校验：物理缺单位、g 不一致、分步给分、化学配平与相对原子质量，最后一次尝试转为提醒不丢题，旧调用不受影响');
}

// ====================== 物理 / 化学图元 ======================
{
  const { parseFigureSpec } = await import(src('figures/ai/dsl.ts'));
  const render = await import(src('figures/ai/render.ts'));
  const errs = (raw: unknown) => parseFigureSpec(raw).errors as string[];
  const base = (items: unknown[], points: unknown[] = [{ id: 'O', at: [0, 0] }]) => ({ version: 1, kind: 'diagram', points, items });
  const force = base([
    { type: 'rect', at: [-1, 0], w: 2, h: 1, label: 'm' },
    { type: 'force', at: 'O', angle: -90, length: 1.5, label: 'G' },
    { type: 'force', at: 'O', angle: 90, label: 'F_N' },
  ]);
  const optics = base([{ type: 'lens', at: 'O', height: 3, kind: 'convex', label: 'L' }, { type: 'pulley', center: 'O', radius: 0.5, mount: 'top' }]);
  const circuit = base(
    [
      { type: 'component', kind: 'diode', from: 'A', to: 'B' },
      { type: 'component', kind: 'inductor', from: 'B', to: 'C', label: 'L' },
      { type: 'component', kind: 'acSource', from: 'C', to: 'D' },
      { type: 'segment', from: 'D', to: 'A' },
    ],
    [{ id: 'A', at: [0, 0] }, { id: 'B', at: [4, 0] }, { id: 'C', at: [4, 3] }, { id: 'D', at: [0, 3] }],
  );
  const lab = base([
    { type: 'apparatus', kind: 'alcoholLamp', at: [0, 0], size: 1.5 },
    { type: 'apparatus', kind: 'testTube', at: [0, 2], size: 2, liquid: 0.3, label: 'A' },
    { type: 'apparatus', kind: 'gasJar', at: [4, 0], size: 2 },
    { type: 'apparatus', kind: 'trough', at: [4, 0], size: 1 },
    { type: 'polyline', points: [[0, 4], [2, 4.5], [4, 1.5]], weight: 'bold' },
  ]);
  const ethanol = base([
    {
      type: 'molecule',
      at: [0, 0],
      atoms: [
        { id: 'c1', x: 0, y: 0, el: 'C' },
        { id: 'c2', x: 1, y: 0, el: 'C' },
        { id: 'o1', x: 2, y: 0.5, label: 'OH' },
        { id: 'h1', x: -1, y: 0, el: 'H' },
      ],
      bonds: [{ from: 'c1', to: 'c2' }, { from: 'c2', to: 'o1' }, { from: 'h1', to: 'c1' }],
    },
  ]);
  const benzeneSkeletal = base([
    {
      type: 'molecule',
      at: [0, 0],
      skeletal: true,
      atoms: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, x: Math.cos((i * Math.PI) / 3), y: Math.sin((i * Math.PI) / 3) })),
      bonds: Array.from({ length: 6 }, (_, i) => ({ from: `c${i}`, to: `c${(i + 1) % 6}`, order: i % 2 ? 1 : 2 })),
    },
  ]);
  const valid = { force, optics, circuit, lab, ethanol, benzeneSkeletal };
  for (const [name, raw] of Object.entries(valid)) assert.deepEqual(errs(raw), [], name);
  // 不合法的写法被拒绝（给模型的中文说明）
  assert.match(errs(base([{ type: 'force', at: 'Z', angle: 0 }])).join(), /未定义/);
  assert.match(errs(base([{ type: 'force', at: 'O', angle: 0, length: -1 }])).join(), /正数/);
  assert.match(errs(base([{ type: 'lens', at: 'O', height: 3, kind: 'prism' }])).join(), /convex \| concave/);
  assert.match(errs(base([{ type: 'apparatus', kind: 'teapot', at: [0, 0] }])).join(), /testTube/);
  assert.match(errs(base([{ type: 'apparatus', kind: 'beaker', at: [0, 0], liquid: 1.5 }])).join(), /0–1/);
  assert.match(errs(base([{ type: 'molecule', at: [0, 0], atoms: [{ id: 'a1', x: 0, y: 0 }], bonds: [{ from: 'a1', to: 'zz' }] }])).join(), /已定义的原子/);
  assert.match(errs(base([{ type: 'molecule', at: [0, 0], atoms: [{ id: 'a1', x: 0, y: 0, el: 'cl' }], bonds: [] }])).join(), /首字母大写/);
  assert.match(errs(base([{ type: 'molecule', at: [0, 0], atoms: [{ id: 'a1', x: 0, y: 0 }, { id: 'a1', x: 1, y: 0 }], bonds: [] }])).join(), /重复/);
  assert.match(errs(base([{ type: 'molecule', at: [0, 0], atoms: Array.from({ length: 31 }, (_, i) => ({ id: `a${i}`, x: i, y: 0 })), bonds: [] }])).join(), /1–30/);
  assert.match(errs(base([{ type: 'molecule', at: [0, 0], atoms: [{ id: 'a1', x: 0, y: 0 }, { id: 'a2', x: 1, y: 0 }], bonds: [{ from: 'a1', to: 'a2', order: 4 }] }])).join(), /1–3/);
  assert.match(errs(base([{ type: 'component', kind: 'transistor', from: 'O', to: 'O' }])).join(), /diode/);
  // 渲染：所有参数都是有限数、画面高度合理、标签上下标
  const makeCtx = () => {
    const calls: { m: string; a: unknown[] }[] = [];
    const texts: string[] = [];
    let font = '10px serif';
    const ctx: Record<string, unknown> = {
      lineWidth: 1, strokeStyle: '#000', fillStyle: '#000', textAlign: 'left', textBaseline: 'alphabetic', lineCap: 'butt', lineJoin: 'miter',
      get font() { return font; },
      set font(v: string) { font = v; },
      measureText: (t: string) => ({ width: t.length * (Number(/(\d+)px/.exec(font)?.[1] ?? 10) * 0.55) }),
      fillText: (t: string, ...a: unknown[]) => {
        texts.push(t);
        calls.push({ m: 'fillText', a: [t, ...a] });
      },
    };
    for (const m of ['save', 'restore', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'ellipse', 'rect', 'quadraticCurveTo', 'stroke', 'fill', 'clip', 'fillRect', 'setLineDash', 'translate', 'rotate']) ctx[m] = (...a: unknown[]) => calls.push({ m, a });
    return { ctx, calls, texts };
  };
  const finite = (calls: { m: string; a: unknown[] }[]) => calls.every((c) => c.a.every((v) => typeof v !== 'number' || Number.isFinite(v)));
  for (const [name, raw] of Object.entries(valid)) {
    const { ctx, calls, texts } = makeCtx();
    const size = render.drawFigure(ctx, parseFigureSpec(raw).spec);
    assert.ok(size.height >= 200 && size.height <= 1400, `${name} 高度 ${size.height}`);
    assert.ok(finite(calls), `${name}：所有绘图参数都是有限数`);
    assert.ok(calls.filter((c) => c.m === 'stroke').length >= 2, name);
    if (name === 'force') assert.ok(texts.includes('G') && texts.includes('F') && texts.includes('N'), '力的标注 G、F_N（下标）');
    if (name === 'ethanol') assert.ok(texts.includes('C') && texts.includes('OH') && texts.includes('H'), '结构式原子符号');
    if (name === 'benzeneSkeletal') assert.ok(!texts.includes('C'), '键线式不写碳');
  }
  // 苯环键线式：3 个双键 → 线条数 = 6 + 3
  {
    const { ctx, calls } = makeCtx();
    render.drawFigure(ctx, parseFigureSpec(benzeneSkeletal).spec);
    const strokes = calls.filter((c) => c.m === 'stroke').length;
    assert.ok(strokes >= 9, `双键画两条线（stroke ${strokes}）`);
  }
  // 每种装置都能画，外框随 size 缩放
  for (const k of Object.keys(render.APPARATUS_ASPECT)) {
    const { ctx, calls } = makeCtx();
    const box = render.drawApparatus(ctx, 3, k, { x: 500, y: 600 }, 300, 0.4);
    assert.ok(finite(calls) && box.h === 300 && box.w > 0 && box.y === 300, k);
    assert.ok(calls.some((c) => c.m === 'stroke'), `${k} 有线条`);
  }
  const { spec: fs } = parseFigureSpec(force);
  const ext = render.subjectExtent(fs.items[1], { pts: new Map([['O', { x: 0, y: 0 }]]) });
  assert.ok(ext.some((v: { y: number }) => v.y <= -1.5), '力的终点进入取景范围');
  ok('物理/化学图元：力（作用点、方向、长度、下标标注）、滑轮、凸/凹透镜、二极管/电感/交流电源、12 种实验装置（液面）、结构式与键线式（单/双/三键、基团、电荷）；校验拒绝未定义点、非正长度、未知种类、液面越界、键连到不存在的原子、元素小写、原子重复/过多、键级越界；渲染参数有限、取景包含图元、双键两条线、键线式不写碳');
}

// ====================== 组卷默认值、额外要求题型词 ======================
{
  const PO = await import(src('exam/paperOps.ts'));
  assert.deepEqual(['单选', '解答', '计算', '实验', '实验探究', '推断'].map(PO.defaultAnswerLines), [0, 8, 8, 6, 8, 6]);
  assert.equal(PO.defaultScore({ explanation: '（2分）…（3分）…（1分）' }), 6, '加入试卷时默认分值 = 分步给分之和');
  assert.equal(PO.defaultScore({ explanation: '无标记' }), null);
  const sorted = PO.sortByType([{ question: { type: '计算' } }, { question: { type: '单选' } }, { question: { type: '实验' } }, { question: { type: '填空' } }].map((x, i) => ({ ...x, id: `i${i}` })));
  assert.deepEqual(sorted.map((x: { question: { type: string } }) => x.question.type), ['单选', '填空', '实验', '计算'], '物理卷：选择 → 填空 → 实验 → 计算');
  const { checkExtra } = await import(src('ai/extra.ts'));
  const p = { type: '单选', types: ['单选'], count: 2, difficulty: '中等' };
  assert.match(checkExtra('出两道计算题', p).conflicts.join(), /计算/);
  assert.match(checkExtra('实验探究题', p).conflicts.join(), /实验探究/);
  assert.equal(checkExtra('计算题', { ...p, type: '计算', types: ['计算'] }).conflicts.length, 0);
  ok('组卷：新题型的答题空白默认行数、默认分值取分步给分之和、分节顺序；额外要求里的「计算题 / 实验探究题」按新题型判断冲突');
}

console.log(`\n全部 ${n} 项通过`);
