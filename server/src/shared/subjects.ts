// 学科注册表（无依赖，前后端共用：web/src/subjects/subjects.ts 转出）。
// 每个学科一份配置：题型、默认题型、需要分步给分的题型、识别 / 命题 / 作图提示词片段、推荐图元、答题空白。
// 新增学科：在 SUBJECT_IDS 加 id，在 SUBJECTS 加一份配置（必要时在 QUESTION_TYPES 末尾追加题型），其余代码按配置工作。

/** 全部题型，顺序即试卷分节顺序（客观题在前，大题在后）。新增题型只能追加，不要重排已有的。 */
export const QUESTION_TYPES = ['单选', '多选', '填空', '判断', '实验', '推断', '实验探究', '解答', '计算'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** 开放作答（大题）：没有选项，answer 写结论，explanation 写过程。 */
export const OPEN_TYPES: readonly QuestionType[] = ['实验', '推断', '实验探究', '解答', '计算'];
export const isOpenType = (t: string) => (OPEN_TYPES as readonly string[]).includes(t);

export const SUBJECT_IDS = ['math', 'physics', 'chemistry'] as const;
export type SubjectId = (typeof SUBJECT_IDS)[number];
export const DEFAULT_SUBJECT: SubjectId = 'math';

export interface SubjectConfig {
  id: SubjectId;
  /** 中文名：参数里的 subject、提示词、界面都用它 */
  label: string;
  /** 工具栏上的单字 */
  short: string;
  /** 本学科可选题型（顺序即界面顺序） */
  types: readonly QuestionType[];
  defaultTypes: readonly QuestionType[];
  /** 需要按步骤给分的题型：explanation 每个关键步骤后写「（n分）」 */
  stepScored: readonly QuestionType[];
  /** 物理：可选重力加速度 g */
  hasG: boolean;
  /** 学生版答题空白默认行数（未列出的题型用通用默认） */
  answerLines: Partial<Record<QuestionType, number>>;
  /** 推荐的作图种类与图元（写进作图提示词，界面也用来提示） */
  figureHint: string;
  /** 题型说明（命题提示词里逐条列出本学科的题型要求） */
  typeGuide: Partial<Record<QuestionType, string>>;
  /** 识别提示：这一学科板书的常见写法与易混淆处 */
  recognize: string;
  /** 命题要求：书写规范、量与单位、校验规则 */
  generate: string;
}

export const SUBJECTS: Record<SubjectId, SubjectConfig> = {
  math: {
    id: 'math',
    label: '数学',
    short: '数',
    types: ['单选', '多选', '填空', '判断', '解答'],
    defaultTypes: ['单选'],
    stepScored: ['解答'],
    hasG: false,
    answerLines: { 解答: 8 },
    figureHint: '平面几何（geometry）、坐标系与函数图象（coordinate）、立体几何（solid，at3 斜二测）、数轴（numberline）、统计图（chart）',
    typeGuide: {
      解答: '解答题：answer 写最终结论；explanation 按评分标准分步书写，每个关键步骤末尾写「（n分）」，各步分值之和即本题满分（一般 8–12 分）。',
    },
    recognize: `数学板书：公式一律用 $...$ 包裹的 LaTeX（分式 \\frac、根号 \\sqrt、上下标、向量 \\vec、角 \\angle、三角形 \\triangle、平行 \\parallel、垂直 \\perp）。注意 1/l、2/z、0/O、x/×、5/S 的混淆；分式与根号的范围不清时标 low。`,
    generate: `数学书写：所有数学式用 $...$ 包裹的 LaTeX；几何题中点名用大写字母，角用 $\\angle ABC$，线段长度不加单位（除非是应用题）。`,
  },
  physics: {
    id: 'physics',
    label: '物理',
    short: '物',
    types: ['单选', '多选', '填空', '实验', '计算'],
    defaultTypes: ['单选'],
    stepScored: ['计算'],
    hasG: true,
    answerLines: { 计算: 8, 实验: 6 },
    figureHint:
      '受力分析（diagram：rect 物体 + force 力箭头，标 G、F_N、f、F）、斜面/滑轮/弹簧（surface、pulley、spring）、电路（component 用国标符号：电阻、滑动变阻器、电源、灯、开关、电流表、电压表、电容、二极管、电感、交流电源）、运动图像（coordinate：v–t、x–t 用 polyline，axes 标「t/s」「v/(m·s^{-1})」）、光路（lens 凸/凹透镜、surface 作平面镜，光线用带箭头的 segment）',
    typeGuide: {
      计算: '计算题：已知量与所求量都带单位；explanation 按「写公式 → 代入数据（带单位）→ 得出结果（带单位）」分步书写，每个关键步骤末尾写「（n分）」；answer 写出每一问的结果，数值后必须带单位。',
      实验: '实验题：围绕实验原理、器材选择、步骤、读数（注意估读）、数据处理（列表或作图）、误差分析设问；读数与结果带单位并注意有效数字。',
      填空: '填空题：数值结果要带单位（若题干的空后已写单位，answer 只写数值）。',
    },
    recognize: `物理板书：物理量用规范符号（v、a、F、m、g、t、s、x、W、P、E_k、I、U、R、ρ、λ），下标用 _（$F_N$、$v_0$）；单位与数值之间留空，写成 $3.0\\ \\mathrm{m/s}$ 或「3.0 m/s」，注意 m/s²、kg·m/s、Ω、μ 的写法；不要把有效数字末尾的 0 丢掉（「2.50 V」不是「2.5 V」）。受力图、电路图、运动图像写出结构化描述（哪些力、方向、元件与连接方式、坐标轴的量与单位）。注意 v/ν、l/1、Ω/Q、μ/u 的混淆。`,
    generate: `物理书写与校验：
- 物理量用规范符号与国际单位（SI），数值与单位之间空一格，复合单位写成 m/s、m/s^2、N·m、kg·m/s；单位不写成 LaTeX 斜体（写 $\\mathrm{m/s^2}$ 或直接写文字「m/s²」）。
- 题干给出的数据要标明单位并保持有效数字（如 2.0 kg、0.50 m）；计算结果的有效数字与题给数据中最少的有效数字一致（通常 2–3 位）。
- 取重力加速度按 params.g（未给出时初中取 g = 10 N/kg、高中取 g = 10 m/s²），题干中要写明「g 取 …」。
- 受力分析、运动过程要与情境一致：不出现与题设矛盾的摩擦、方向或电路连接。`,
  },
  chemistry: {
    id: 'chemistry',
    label: '化学',
    short: '化',
    types: ['单选', '填空', '推断', '实验探究', '计算'],
    defaultTypes: ['单选'],
    stepScored: ['计算'],
    hasG: false,
    answerLines: { 计算: 8, 实验探究: 8, 推断: 6 },
    figureHint:
      '常见实验装置（diagram：apparatus 试管、烧杯、圆底烧瓶、锥形瓶、酒精灯、集气瓶、水槽、漏斗、分液漏斗、长颈漏斗、铁架台、U 形管，导管用 weight 为 bold 的 polyline 连接）、有机物结构式/键线式（molecule：atoms + bonds，单/双/三键）、溶解度曲线与反应进程图（coordinate）、统计图（chart）',
    typeGuide: {
      推断: '推断题：给出框图或文字描述的转化关系与「题眼」（颜色、状态、特征反应、用途），answer 写出推断出的物质化学式与所问的化学方程式；推断结果必须唯一且与全部条件相符。',
      实验探究: '实验探究题：按「提出问题 → 猜想与假设 → 设计实验（操作、现象、结论）→ 反思评价」设问，现象与结论对应；涉及的化学方程式必须配平并注明条件。',
      计算: '计算题：题干末尾写「可能用到的相对原子质量：H-1 C-12 O-16 …」（只列用到的元素）；explanation 按「设未知数 → 写化学方程式 → 找已知量与未知量的关系（相对分子质量 × 化学计量数）→ 列比例式 → 求解 → 作答」分步书写，每个关键步骤末尾写「（n分）」。',
    },
    recognize: `化学板书：化学式与化学方程式一律写成 $\\ce{...}$（mhchem 写法）：下标直接写数字（$\\ce{H2SO4}$），离子电荷写成 ^{2-} 或 ^2-（$\\ce{SO4^2-}$、$\\ce{Fe^3+}$），状态符号写 ^ 与 v（气体↑、沉淀↓），反应条件写在箭头上（$\\ce{2H2 + O2 ->[点燃] 2H2O}$、$\\ce{->[\\Delta]}$、$\\ce{->[催化剂][\\Delta]}$），可逆反应用 <=>。元素符号首字母大写、第二个字母小写（Co 是钴、CO 是一氧化碳），注意 0/O、l/I、Cl/CI 的混淆；看不清的元素符号标 low 并给出候选。`,
    generate: `化学书写与校验：
- 化学式、离子、化学方程式一律写成 $\\ce{...}$（mhchem 写法），如 $\\ce{CaCO3 + 2HCl -> CaCl2 + H2O + CO2 ^}$、$\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}$；离子方程式如 $\\ce{Ba^2+ + SO4^2- -> BaSO4 v}$。
- 化学方程式必须配平（原子守恒；离子方程式还要电荷守恒），注明反应条件（点燃、\\Delta、催化剂、高温、通电）与气体/沉淀符号。
- 只使用真实存在、学段内常见的物质与反应；相对原子质量用教材常用值（H 1、C 12、N 14、O 16、Na 23、Mg 24、Al 27、S 32、Cl 35.5、K 39、Ca 40、Fe 56、Cu 64、Zn 65、Ag 108、Ba 137）。`,
  },
};

/** 由 id 或中文名（「高中物理」「化学」）得到学科；认不出时返回 null。 */
export function subjectFromText(v: unknown): SubjectId | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if ((SUBJECT_IDS as readonly string[]).includes(s)) return s as SubjectId;
  for (const id of SUBJECT_IDS) if (s.includes(SUBJECTS[id].label)) return id;
  return null;
}

/** 同上，认不出时用默认学科（数学）——旧数据、空值、自由输入的学科名都能落到一个学科上。 */
export const subjectOf = (v: unknown): SubjectId => subjectFromText(v) ?? DEFAULT_SUBJECT;

export const subjectLabel = (id: SubjectId) => SUBJECTS[id].label;

/** 把题型列表收窄到学科可用的题型；一个都不剩时用学科默认题型。 */
export function typesForSubject(types: readonly string[] | undefined, subject: SubjectId): QuestionType[] {
  const allowed = SUBJECTS[subject].types;
  const kept = allowed.filter((t) => (types ?? []).includes(t));
  return kept.length ? [...kept] : [...SUBJECTS[subject].defaultTypes];
}

export const G_CHOICES = [9.8, 10] as const;
export type GValue = (typeof G_CHOICES)[number];
export const normalizeG = (v: unknown): GValue | undefined => (v === 9.8 || v === 10 ? v : undefined);

/** 命题提示词里的学科段落：书写与校验规则 + 本批用到的题型说明 + g 的取值。 */
export function subjectGenerateBlock(subject: SubjectId, types: readonly string[] = [], g?: GValue): string {
  const c = SUBJECTS[subject];
  const guides = [...new Set(types)].map((t) => c.typeGuide[t as QuestionType]).filter(Boolean);
  const gLine = c.hasG && g ? `\n- 本批题目取 g = ${g} ${g === 10 ? 'm/s²（初中写 10 N/kg）' : 'm/s²（初中写 9.8 N/kg）'}，题干中写明。` : '';
  const steps = c.stepScored.length ? `\n- 需要分步给分的题型：${c.stepScored.join('、')}（explanation 每个关键步骤末尾写「（n分）」，至少 2 步）。` : '';
  const open = [...new Set(types)].filter((t) => t !== '解答' && isOpenType(t));
  const openLine = open.length ? `\n- ${open.join('、')}题没有选项（options 为空数组），answer 按小问顺序写出各问结果，多问用「；」分隔。` : '';
  return `【学科：${c.label}】\n${c.generate}${gLine}${steps}${openLine}${guides.length ? `\n${guides.map((x) => `- ${x}`).join('\n')}` : ''}`;
}

export const subjectRecognizeBlock = (subject: SubjectId) => `【学科：${SUBJECTS[subject].label}】${SUBJECTS[subject].recognize}`;

export const subjectFigureBlock = (subject: SubjectId) => `【学科：${SUBJECTS[subject].label}】本学科常用：${SUBJECTS[subject].figureHint}。`;

/** 解析里的分步给分标记「（2分）」「(2分)」「【2分】」→ 各步分值。 */
export function stepScores(explanation: string): number[] {
  const out: number[] = [];
  const re = /[（(【\[]\s*(\d+(?:\.5)?)\s*分\s*[）)】\]]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(explanation))) out.push(Number(m[1]));
  return out;
}

/** 分步给分的满分（没有标记时 null）。 */
export function stepScoreTotal(explanation: string): number | null {
  const s = stepScores(explanation);
  return s.length ? s.reduce((a, b) => a + b, 0) : null;
}

/**
 * 板书的学科：存了合法 id 就用它；旧板书没有 → 按题卡出题参数里的学科（多数）推断；都没有 → 数学。
 */
export function inferBoardSubject(raw: { subject?: unknown; cards?: unknown } | null | undefined): SubjectId {
  if (raw && typeof raw.subject === 'string' && (SUBJECT_IDS as readonly string[]).includes(raw.subject)) return raw.subject as SubjectId;
  const votes = new Map<SubjectId, number>();
  for (const c of Array.isArray(raw?.cards) ? raw!.cards as unknown[] : []) {
    const p = (c as { gen?: { params?: { subject?: unknown } }; source?: { params?: { subject?: unknown } } }) ?? {};
    const id = subjectFromText(p.gen?.params?.subject ?? p.source?.params?.subject);
    if (id) votes.set(id, (votes.get(id) ?? 0) + 1);
  }
  let best: SubjectId = DEFAULT_SUBJECT;
  let n = 0;
  for (const [id, k] of votes) if (k > n) [best, n] = [id, k];
  return best;
}

