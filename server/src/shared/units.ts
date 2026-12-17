// 物理量、单位与有效数字（无依赖，前后端共用）。
// - parseUnit：「m/s²」「kg·m/s」「J/(kg·℃)」「km/h」「g/cm^3」「Ω·m」→ 量纲（SI 基本量的指数）与换算系数；
// - parseNumber / sigFigs：「2.50」「2.5×10³」「1.2e-3」「3.0×10^{8}」的数值与有效数字位数；
// - extractQuantities：从题干/答案文字（含 LaTeX 写法）里找出「数值 + 单位」；
// - physicsAnswerIssues：计算题、实验题答案里的数值必须带单位，有效数字与题给数据一致（偏差过大时提醒）。

/** 量纲：m kg s A K mol */
export type Dim = [number, number, number, number, number, number];
const D = (m = 0, kg = 0, s = 0, A = 0, K = 0, mol = 0): Dim => [m, kg, s, A, K, mol];

const BASE: Record<string, { dim: Dim; f: number; prefix?: boolean }> = {
  m: { dim: D(1), f: 1, prefix: true },
  g: { dim: D(0, 1), f: 1e-3, prefix: true },
  t: { dim: D(0, 1), f: 1e3 },
  s: { dim: D(0, 0, 1), f: 1, prefix: true },
  min: { dim: D(0, 0, 1), f: 60 },
  h: { dim: D(0, 0, 1), f: 3600 },
  A: { dim: D(0, 0, 0, 1), f: 1, prefix: true },
  K: { dim: D(0, 0, 0, 0, 1), f: 1 },
  '℃': { dim: D(0, 0, 0, 0, 1), f: 1 },
  '°C': { dim: D(0, 0, 0, 0, 1), f: 1 },
  mol: { dim: D(0, 0, 0, 0, 0, 1), f: 1, prefix: true },
  N: { dim: D(1, 1, -2), f: 1, prefix: true },
  J: { dim: D(2, 1, -2), f: 1, prefix: true },
  W: { dim: D(2, 1, -3), f: 1, prefix: true },
  Pa: { dim: D(-1, 1, -2), f: 1, prefix: true },
  C: { dim: D(0, 0, 1, 1), f: 1, prefix: true },
  V: { dim: D(2, 1, -3, -1), f: 1, prefix: true },
  'Ω': { dim: D(2, 1, -3, -2), f: 1, prefix: true },
  F: { dim: D(-2, -1, 4, 2), f: 1, prefix: true },
  T: { dim: D(0, 1, -2, -1), f: 1, prefix: true },
  Wb: { dim: D(2, 1, -2, -1), f: 1 },
  Hz: { dim: D(0, 0, -1), f: 1, prefix: true },
  L: { dim: D(3), f: 1e-3, prefix: true },
  eV: { dim: D(2, 1, -2), f: 1.602176634e-19, prefix: true },
  kWh: { dim: D(2, 1, -2), f: 3.6e6 },
  'kW·h': { dim: D(2, 1, -2), f: 3.6e6 },
  rad: { dim: D(), f: 1 },
  '°': { dim: D(), f: Math.PI / 180 },
  '%': { dim: D(), f: 0.01 },
};
const PREFIX: Record<string, number> = { G: 1e9, M: 1e6, k: 1e3, h: 1e2, d: 1e-1, c: 1e-2, m: 1e-3, 'μ': 1e-6, u: 1e-6, n: 1e-9, p: 1e-12 };

const SUP: Record<string, string> = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁻': '-' };

/** 一个单位符号（可带词头）：「km」「mA」「μF」「kg」。 */
function atom(sym: string): { dim: Dim; f: number } | null {
  if (BASE[sym]) return BASE[sym];
  for (const [p, pf] of Object.entries(PREFIX)) {
    if (!sym.startsWith(p)) continue;
    const b = BASE[sym.slice(p.length)];
    if (b?.prefix) return { dim: b.dim, f: b.f * pf };
  }
  return null;
}

const addDim = (a: Dim, b: Dim, k = 1): Dim => a.map((x, i) => x + k * b[i]) as Dim;
export const sameDim = (a: Dim, b: Dim) => a.every((x, i) => x === b[i]);
export const DIMENSIONLESS: Dim = D();

/** 解析单位表达式；不认识返回 null。乘号：· * . 空格；除号 /；指数 ^2 ^{-1} ² ⁻¹；括号一层。 */
export function parseUnit(raw: string): { dim: Dim; f: number } | null {
  let s = raw.trim().replace(/[⁰¹²³⁴⁻]/g, (c) => SUP[c]).replace(/\^\{([^}]*)\}/g, '^$1').replace(/\s*([·*/()])\s*/g, '$1').replace(/\s+/g, '·');
  if (!s) return null;
  if (BASE[s]) return BASE[s];
  s = s.replace(/kW·h/g, 'kWh');
  let pos = 0;
  const term = (): { dim: Dim; f: number } | null => {
    let r: { dim: Dim; f: number };
    if (s[pos] === '(') {
      pos++;
      const inner = expr();
      if (!inner || s[pos] !== ')') return null;
      pos++;
      r = inner;
    } else {
      const m = /^(°C|℃|Ω|°|%|[A-Za-zμ]+)/.exec(s.slice(pos));
      if (!m) return null;
      pos += m[0].length;
      const a = atom(m[0]);
      if (!a) return null;
      r = a;
    }
    const e = /^(?:\^)?(-?\d)/.exec(s.slice(pos));
    if (e && (s[pos] === '^' || /\d|-/.test(s[pos]))) {
      pos += e[0].length;
      const k = Number(e[1]);
      r = { dim: r.dim.map((x) => x * k) as Dim, f: r.f ** k };
    }
    return r;
  };
  const expr = (): { dim: Dim; f: number } | null => {
    let r = term();
    if (!r) return null;
    while (pos < s.length && (s[pos] === '·' || s[pos] === '*' || s[pos] === '.' || s[pos] === '/')) {
      const op = s[pos++];
      const t = term();
      if (!t) return null;
      r = op === '/' ? { dim: addDim(r.dim, t.dim, -1), f: r.f / t.f } : { dim: addDim(r.dim, t.dim), f: r.f * t.f };
    }
    return r;
  };
  const r = expr();
  return r && pos === s.length ? r : null;
}

/** 数值写法：普通小数、科学计数法（×10³、×10^{-3}、e-3）。 */
export const NUMBER_RE = /[-−]?\d+(?:\.\d+)?(?:\s*[×x*]\s*10\s*(?:\^\s*\{?\s*[-−]?\d+\s*\}?|[⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)|[eE][-+]?\d+)?/;

export function parseNumber(s: string): number | null {
  const t = s.replace(/−/g, '-').replace(/\s+/g, '');
  const m = /^(-?\d+(?:\.\d+)?)(?:[×x*]10\^?\{?(-?\d+)\}?|[×x*]10([⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)|[eE]([-+]?\d+))?$/.exec(t);
  if (!m) return null;
  const sup = m[3] ? Number(m[3].replace(/./g, (c) => ({ '⁻': '-', '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' })[c] ?? c)) : undefined;
  const exp = m[2] !== undefined ? Number(m[2]) : sup !== undefined ? sup : m[4] !== undefined ? Number(m[4]) : 0;
  return Number(m[1]) * 10 ** exp;
}

/**
 * 有效数字位数（看尾数部分）：前导 0 不算；小数末尾的 0 算；没有小数点的整数末尾 0 有歧义（如 1500），按全部计数并标 ambiguous。
 */
export function sigFigs(s: string): { n: number; ambiguous: boolean } {
  const mant = s.replace(/−/g, '-').replace(/\s+/g, '').replace(/^-/, '').split(/[×x*eE]/)[0];
  if (!/^\d+(\.\d+)?$/.test(mant)) return { n: 0, ambiguous: true };
  const hasDot = mant.includes('.');
  const digits = mant.replace('.', '').replace(/^0+/, '');
  if (!digits) return { n: 1, ambiguous: false }; // 0、0.0
  if (hasDot) return { n: digits.length, ambiguous: false };
  const trimmed = digits.replace(/0+$/, '');
  return { n: digits.length, ambiguous: trimmed.length !== digits.length };
}

/** LaTeX 写法转成便于识别单位的纯文本：\mathrm{m/s^2} → m/s^2，\Omega → Ω，\mu → μ，\cdot → ·，^\circ C → °C。 */
export function plainPhysics(text: string): string {
  return text
    .replace(/\$\$?/g, ' ')
    .replace(/\\(?:mathrm|text|rm|operatorname)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\Omega/g, 'Ω')
    .replace(/\\mu\s*/g, 'μ')
    .replace(/\\cdot|\\times(?=\s*[A-Za-zΩμ])/g, '·')
    .replace(/\\times/g, '×')
    .replace(/\^\s*\{?\\circ\}?\s*\\?C|\^\s*\{?\\circ\}?\s*℃/g, '°C')
    .replace(/\^\s*\{?\\circ\}?/g, '°')
    .replace(/\\[,;:! ]|~/g, ' ')
    .replace(/\{(-?\d+)\}/g, '$1');
}

export interface FoundQuantity {
  raw: string;
  /** 在 plainPhysics(text) 中的位置 */
  at: number;
  number: string;
  value: number;
  unit: string;
  /** 单位能解析时的量纲 */
  dim: Dim | null;
  sig: { n: number; ambiguous: boolean };
}

// 单位片段：字母/Ω/μ/°C/℃/% 开头，可含 · / ^ 数字 上标 括号
const UNIT_RE = /(?:°C|℃|%|°|[A-Za-zΩμ(])[A-Za-zΩμ·*/^()\d⁰¹²³⁴⁻{}-]*/y;

/** 找出文字中的「数值 (+ 单位)」。选项字母、编号「(1)」、序号后的数字等不当作物理量。 */
export function extractQuantities(text: string): FoundQuantity[] {
  const s = plainPhysics(text);
  const out: FoundQuantity[] = [];
  const re = new RegExp(NUMBER_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const start = m.index;
    const before = s.slice(Math.max(0, start - 1), start);
    const after0 = s.slice(start + m[0].length);
    // 编号与下标：(1)、①1、x_1、v0、A1、F2 中的数字不是物理量
    if (/[A-Za-z_^]/.test(before) || (/[(（]/.test(before) && /^[)）]/.test(after0))) continue;
    if (/^[.．、]\s*\D/.test(after0) && !/\d/.test(after0[1] ?? '')) continue; // 「1. 」序号
    const value = parseNumber(m[0]);
    if (value === null) continue;
    const ws = /^\s*/.exec(after0)![0];
    UNIT_RE.lastIndex = 0;
    const um = UNIT_RE.exec(after0.slice(ws.length));
    let unit = um ? um[0].replace(/[(]$/, '') : '';
    // 只接受能解析的前缀（「5 m/s，求」中 unit = m/s；「3 倍」不算单位）
    while (unit && !parseUnit(unit)) unit = unit.slice(0, -1);
    out.push({ raw: m[0] + (unit ? ws + unit : ''), at: start, number: m[0], value, unit, dim: unit ? parseUnit(unit)!.dim : null, sig: sigFigs(m[0]) });
    re.lastIndex = start + m[0].length + (unit ? ws.length + unit.length : 0);
  }
  return out;
}

export interface UnitIssue {
  severity: 'error' | 'warn';
  message: string;
}

/**
 * 物理计算题 / 实验题答案检查：
 * - error：答案里的数值没有单位（纯比值、倍数、百分比、次数、序号除外：写成「3 倍」「1:2」「n = 2」之类不会被判缺单位）；
 * - warn：结果的有效数字与题给数据中最少的有效数字相差 2 位以上。
 */
export function physicsAnswerIssues(stem: string, answer: string): UnitIssue[] {
  const issues: UnitIssue[] = [];
  const plainAns = plainPhysics(answer);
  const qs = extractQuantities(answer);
  for (const q of qs) {
    if (q.unit) continue;
    const idx = q.at;
    const tail = plainAns.slice(idx + q.number.length, idx + q.number.length + 3);
    const head = plainAns.slice(Math.max(0, idx - 2), idx);
    if (/^\s*(倍|次|个|种|条|匝|组|:|：|∶|\/\s*\d)/.test(tail) || /[:：∶]\s*$/.test(head)) continue;
    if (/[=＝]\s*$/.test(head) && /^\s*[A-Za-z]/.test(tail)) continue;
    issues.push({ severity: 'error', message: `answer 中的数值「${q.number}」缺少单位（物理计算结果必须带单位，如「${q.number} m/s」）` });
    if (issues.length >= 3) break;
  }
  const given = extractQuantities(stem).filter((q) => q.unit && !q.sig.ambiguous && q.value !== 0);
  if (given.length) {
    const minSig = Math.min(...given.map((q) => q.sig.n));
    for (const q of qs.filter((x) => x.unit && !x.sig.ambiguous && x.value !== 0)) {
      if (Math.abs(q.sig.n - minSig) >= 2) {
        issues.push({ severity: 'warn', message: `结果「${q.raw}」有 ${q.sig.n} 位有效数字，题给数据最少 ${minSig} 位，请核对有效数字` });
        break;
      }
    }
  }
  return issues;
}

/** 题干里写的 g 与参数是否一致（g 取 9.8 / 10）；不一致返回说明。 */
export function gMismatch(text: string, g: 9.8 | 10 | undefined): string | null {
  if (!g) return null;
  const m = /g\s*(?:取|=|＝)\s*(9\.8|10)\b/.exec(plainPhysics(text));
  if (m && Number(m[1]) !== g) return `题干中 g 取 ${m[1]}，与参数要求的 g = ${g} 不一致`;
  return null;
}

/** 识别结果的单位写法规范化：m/s2 → m/s²，Kg → kg，KM → km（只改明确的单位片段）。 */
export function normalizeUnitsText(text: string): string {
  return text
    .replace(/(\d\s*)(Kg|KG)\b/g, '$1kg')
    .replace(/(\d\s*)KM\b/g, '$1km')
    .replace(/\b(m|km|cm)\/s2\b/g, '$1/s²')
    .replace(/(\d\s*)(m|cm|dm)(2|3)\b(?![\d.])/g, (_, n, u, k) => `${n}${u}${k === '2' ? '²' : '³'}`)
    .replace(/(\d)\s*ohm\b/gi, '$1 Ω');
}
