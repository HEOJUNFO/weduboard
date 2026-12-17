// 化学式与化学方程式（无依赖，前后端共用）。
// - parseFormula：「Ca(OH)2」「CuSO4·5H2O」「SO4^2-」「[Cu(NH3)4]^{2+}」→ 各元素原子数与电荷；元素符号按周期表校验；
// - parseEquation：mhchem 写法「2H2 + O2 ->[点燃] 2H2O」「Ba^2+ + SO4^2- -> BaSO4 v」→ 两边物质、系数、条件；
// - balanceIssues：原子守恒、电荷守恒（离子方程式）；
// - findCe：从题目文字中取出全部 \ce{...}；
// - molarMass / relativeMassLine：相对分子质量、「可能用到的相对原子质量」行；
// - chemRuns：化学式标注的上下标排版（图中标签用）；
// - normalizeChemText：识别结果里常见的 0/O、大小写混淆（只按常见物质表纠正）。

export const ELEMENTS = `H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og`.split(' ');
const ELEMENT_SET = new Set(ELEMENTS);
export const isElement = (s: string) => ELEMENT_SET.has(s);

/** 教材常用相对原子质量 */
export const ATOMIC_MASS: Record<string, number> = {
  H: 1, He: 4, Li: 7, C: 12, N: 14, O: 16, F: 19, Ne: 20, Na: 23, Mg: 24, Al: 27, Si: 28, P: 31, S: 32, Cl: 35.5, Ar: 40, K: 39, Ca: 40,
  Mn: 55, Fe: 56, Cu: 64, Zn: 65, Br: 80, Ag: 108, I: 127, Ba: 137, Hg: 201, Pb: 207, Cr: 52, Ni: 59, Co: 59, Sn: 119, Au: 197,
};

export interface Formula {
  atoms: Record<string, number>;
  charge: number;
  /** 电子 e- */
  electron?: boolean;
}

export class ChemError extends Error {}

function mergeInto(a: Record<string, number>, b: Record<string, number>, k = 1) {
  for (const [el, n] of Object.entries(b)) a[el] = (a[el] ?? 0) + n * k;
}

/** 解析化学式（可带电荷、结晶水）。不合法时抛 ChemError（中文说明）。 */
export function parseFormula(raw: string): Formula {
  let s = raw.trim().replace(/\s+/g, '');
  if (/^e(\^?\{?-\}?|-)$/.test(s)) return { atoms: {}, charge: -1, electron: true };
  // 电荷：^2-、^{2-}、^+、^{3+}；也接受末尾的 2-（mhchem 允许 SO4^2- 的写法，裸写 2- 则要求前面是 ^）
  let charge = 0;
  const cm = /\^\{?(\d*)([+-])\}?$/.exec(s);
  if (cm) {
    charge = (cm[1] ? Number(cm[1]) : 1) * (cm[2] === '+' ? 1 : -1);
    s = s.slice(0, cm.index);
  }
  if (!s) throw new ChemError('空的化学式');
  const atoms: Record<string, number> = {};
  for (const [pi, part] of s.split(/[·*.]/).entries()) {
    if (!part) throw new ChemError(`「${raw}」中结晶水写法不完整`);
    const lead = /^(\d+)/.exec(part);
    const k = pi > 0 && lead ? Number(lead[1]) : 1;
    const body = pi > 0 && lead ? part.slice(lead[1].length) : part;
    let pos = 0;
    const group = (close?: string): Record<string, number> => {
      const acc: Record<string, number> = {};
      while (pos < body.length) {
        const c = body[pos];
        if (c === '(' || c === '[') {
          pos++;
          const inner = group(c === '(' ? ')' : ']');
          const n = /^\d+/.exec(body.slice(pos));
          if (n) pos += n[0].length;
          mergeInto(acc, inner, n ? Number(n[0]) : 1);
        } else if (c === ')' || c === ']') {
          if (c !== close) throw new ChemError(`「${raw}」括号不匹配`);
          pos++;
          return acc;
        } else {
          const m = /^([A-Z][a-z]?)(\d*)/.exec(body.slice(pos));
          if (!m) throw new ChemError(`「${raw}」中「${body.slice(pos, pos + 2)}」不是元素符号（元素符号首字母大写）`);
          // 两个字母不是元素、但首字母是：按单字母元素 + 后续处理（如 CO = C + O）
          let sym = m[1];
          let num = m[2];
          if (!isElement(sym) && sym.length === 2 && isElement(sym[0])) {
            sym = sym[0];
            num = '';
          }
          if (!isElement(sym)) throw new ChemError(`「${sym}」不是元素符号`);
          pos += sym.length + num.length;
          acc[sym] = (acc[sym] ?? 0) + (num ? Number(num) : 1);
        }
      }
      if (close) throw new ChemError(`「${raw}」括号不匹配`);
      return acc;
    };
    mergeInto(atoms, group(), k);
  }
  return { atoms, charge };
}

export interface Species {
  coef: number;
  formula: string;
  parsed: Formula;
  /** 气体 ↑ / 沉淀 ↓ / (s)(l)(g)(aq) */
  state?: string;
}
export interface Equation {
  left: Species[];
  right: Species[];
  arrow: '->' | '<=>' | '=' | '<-';
  /** 箭头上方 / 下方的条件（点燃、\Delta、催化剂、高温、通电…） */
  conditions: string[];
}

const ARROW_RE = /\s*(<=>|<->|->|<-|={1,3}|⇌|→|⟶)\s*(?:\[([^\]]*)\])?(?:\[([^\]]*)\])?\s*/;

function parseCoef(s: string): number {
  if (/^\d+\/\d+$/.test(s)) {
    const [a, b] = s.split('/').map(Number);
    return a / b;
  }
  return Number(s);
}

function parseSpecies(raw: string): Species {
  let s = raw.trim();
  let state: string | undefined;
  const st = /\s*(?:\((s|l|g|aq)\)|\s(\^|v)|(↑|↓))$/.exec(s);
  if (st) {
    state = st[1] ?? (st[2] === '^' || st[3] === '↑' ? '↑' : '↓');
    s = s.slice(0, st.index).trim();
  }
  const cm = /^(\d+\/\d+|\d+)\s*(?=[A-Z(\[e])/.exec(s);
  const coef = cm ? parseCoef(cm[1]) : 1;
  const formula = cm ? s.slice(cm[0].length) : s;
  return { coef, formula, parsed: parseFormula(formula), ...(state ? { state } : {}) };
}

/** 解析一条化学方程式（mhchem 写法；物质之间用「 + 」分隔，两边要有空格）。 */
export function parseEquation(raw: string): Equation {
  const s = raw.trim();
  const m = ARROW_RE.exec(s);
  if (!m) throw new ChemError('没有反应箭头（->、<=>、=）');
  const lhs = s.slice(0, m.index);
  const rhs = s.slice(m.index + m[0].length);
  const sym = m[1];
  const arrow: Equation['arrow'] = sym === '<=>' || sym === '<->' || sym === '⇌' ? '<=>' : sym === '<-' ? '<-' : /^=+$/.test(sym) ? '=' : '->';
  const conditions = [m[2], m[3]].filter((x): x is string => !!x && !!x.trim()).map((x) => x.trim());
  const side = (t: string) => {
    const parts = t.split(/\s+\+\s+/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) throw new ChemError('方程式一边没有物质');
    return parts.map(parseSpecies);
  };
  return { left: side(lhs), right: side(rhs), arrow, conditions };
}

function tally(side: Species[]) {
  const atoms: Record<string, number> = {};
  let charge = 0;
  for (const sp of side) {
    mergeInto(atoms, sp.parsed.atoms, sp.coef);
    charge += sp.parsed.charge * sp.coef;
  }
  return { atoms, charge };
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** 配平检查：返回问题说明（空数组 = 原子与电荷都守恒）。 */
export function balanceIssues(eq: Equation): string[] {
  const L = tally(eq.left);
  const R = tally(eq.right);
  const out: string[] = [];
  for (const el of [...new Set([...Object.keys(L.atoms), ...Object.keys(R.atoms)])]) {
    const a = round6(L.atoms[el] ?? 0);
    const b = round6(R.atoms[el] ?? 0);
    if (a !== b) out.push(`${el} 原子左边 ${a} 个、右边 ${b} 个`);
  }
  if (round6(L.charge) !== round6(R.charge)) out.push(`电荷左边 ${fmtCharge(L.charge)}、右边 ${fmtCharge(R.charge)}`);
  return out;
}
const fmtCharge = (c: number) => (c === 0 ? '0' : `${Math.abs(round6(c))}${c > 0 ? '+' : '-'}`);

/** 取出文字中的全部 \ce{...}（支持嵌套花括号）。 */
export function findCe(text: string): string[] {
  const out: string[] = [];
  const re = /\\ce\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < text.length && depth; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
    }
    if (depth === 0) out.push(text.slice(start, i - 1));
    re.lastIndex = i;
  }
  return out;
}

const isEquationText = (ce: string) => ARROW_RE.test(ce) && /[A-Z]/.test(ce);

/**
 * 题目文字里的化学书写问题（给模型修正用）：
 * - \ce{} 中的化学方程式不配平、元素符号不存在、括号不匹配；
 * - 单独的化学式元素符号不存在。
 * 无法解析的片段（如文字说明「\ce{(浓)}」）跳过，不误报。
 */
export function chemTextIssues(text: string): string[] {
  const out: string[] = [];
  for (const ce of findCe(text)) {
    try {
      if (isEquationText(ce)) {
        const eq = parseEquation(ce.replace(/\\(Delta|triangle)/g, '△'));
        const b = balanceIssues(eq);
        if (b.length) out.push(`化学方程式「${ce}」未配平：${b.join('；')}`);
      } else if (/^[A-Z(\[][A-Za-z0-9()[\]·.^{}+-]*$/.test(ce.trim())) parseFormula(ce);
    } catch (e) {
      if (e instanceof ChemError && /不是元素符号|括号不匹配/.test(e.message)) out.push(`「${ce}」：${e.message}`);
    }
    if (out.length >= 4) break;
  }
  return out;
}

/** 相对分子质量（用教材常用相对原子质量）；含表外元素时返回 null。 */
export function molarMass(formula: string): number | null {
  const f = parseFormula(formula);
  let m = 0;
  for (const [el, n] of Object.entries(f.atoms)) {
    const a = ATOMIC_MASS[el];
    if (a === undefined) return null;
    m += a * n;
  }
  return round6(m);
}

/** 「可能用到的相对原子质量：H-1 C-12 O-16」——按周期表顺序列出这些物质用到的元素。 */
export function relativeMassLine(formulas: readonly string[]): string {
  const els = new Set<string>();
  for (const f of formulas) {
    try {
      for (const el of Object.keys(parseFormula(f).atoms)) els.add(el);
    } catch {
      /* 跳过 */
    }
  }
  const list = ELEMENTS.filter((e) => els.has(e) && ATOMIC_MASS[e] !== undefined);
  return list.length ? `可能用到的相对原子质量：${list.map((e) => `${e}-${ATOMIC_MASS[e]}`).join(' ')}` : '';
}

export type ChemRun = { text: string; kind: 'n' | 'sub' | 'sup' };

/** 化学式标签的排版：数字作下标（系数除外），^ 后的电荷作上标。「CH3」→ C H ₃；「SO4^2-」→ SO ₄ ²⁻。 */
export function chemRuns(label: string): ChemRun[] {
  const out: ChemRun[] = [];
  const push = (text: string, kind: ChemRun['kind']) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ text, kind });
  };
  let i = 0;
  const s = label.replace(/\s+/g, '');
  const lead = /^\d+/.exec(s);
  if (lead) {
    push(lead[0], 'n');
    i = lead[0].length;
  }
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '^') {
      const m = /^\^\{?([^}]*)\}?/.exec(s.slice(i));
      push(m![1], 'sup');
      i += m![0].length - 1;
    } else if (/\d/.test(c) && i > 0 && (/[A-Za-z)\]]/.test(s[i - 1]) || (/\d/.test(s[i - 1]) && out[out.length - 1]?.kind === 'sub'))) push(c, 'sub');
    else push(c, 'n');
  }
  return out;
}

/** 识别中常见的写错：把常见物质表里能对上的 0/O、大小写混淆纠正（「H20」→「H2O」、「C02」→「CO2」、「co2」→「CO2」）。 */
export const COMMON_SPECIES = `H2O H2O2 CO CO2 SO2 SO3 NO NO2 N2 O2 O3 H2 Cl2 HCl H2SO4 HNO3 H2CO3 H3PO4 NaOH KOH Ca(OH)2 Ba(OH)2 NH3 NH4Cl NaCl KCl CaCO3 Na2CO3 NaHCO3 K2CO3 CaO MgO Fe2O3 Fe3O4 FeO CuO Al2O3 ZnO MnO2 KMnO4 K2MnO4 KClO3 CuSO4 FeSO4 FeCl3 FeCl2 AgNO3 BaCl2 BaSO4 AgCl CH4 C2H5OH CH3COOH C6H12O6 C2H4 C2H2 C6H6 NaNO3 KNO3 Na2SO4 ZnSO4 MgCl2 CaCl2 Al(OH)3 Fe(OH)3 Cu(OH)2 Mg(OH)2 SiO2 P2O5 H2S Na2O2 NH4NO3 CO(NH2)2`.split(' ');
const SPECIES_BY_KEY = new Map(COMMON_SPECIES.map((f) => [f.toLowerCase().replace(/0/g, 'o'), f]));

export function fixFormulaToken(tok: string): string {
  if (COMMON_SPECIES.includes(tok)) return tok;
  // 系数（数字开头）保留
  const m = /^(\d*)(.+)$/.exec(tok)!;
  const hit = SPECIES_BY_KEY.get(m[2].toLowerCase().replace(/0/g, 'o'));
  return hit ? m[1] + hit : tok;
}

/** 识别结果文字的化学规范化：\ce{} 内与明显的化学式片段按常见物质表纠正；其余原样。 */
export function normalizeChemText(text: string): string {
  const fixTokens = (s: string) => s.replace(/[A-Za-z][A-Za-z0-9()]*\d[A-Za-z0-9()]*|[A-Za-z][A-Za-z0-9()]{1,8}/g, (t) => fixFormulaToken(t));
  return text
    .replace(/\\ce\s*\{([^{}]*)\}/g, (_, inner: string) => `\\ce{${fixTokens(inner)}}`)
    .replace(/(^|[\s，。、；：(（])([A-Za-z][A-Za-z0-9()]*\d[A-Za-z0-9()]*)(?=$|[\s，。、；：)）+=])/g, (_, pre: string, t: string) => pre + fixFormulaToken(t));
}

/**
 * 化学题文字：把 $…$ 之外「明显是化学式 / 方程式」的裸写片段包成 $\ce{…}$，题卡上就能正确显示上下标。
 * 只包常见物质表里的化学式，或含数字下标且能按周期表解析的化学式（如 KAl(SO4)2）；带箭头的整条方程式（物质之间「 + 」）整体包。
 * 已在 $…$ 中的内容不动。
 */
export function wrapBareFormulas(text: string): string {
  const parts = text.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/);
  const UNIT = String.raw`(?:[A-Z][a-z]?\d*|\((?:[A-Z][a-z]?\d*)+\)\d*)+`;
  const FORM = String.raw`(?:\d*${UNIT}(?:·\d*${UNIT})?(?:\^\d*[+-])?)`;
  // 箭头：= / === / → / -> / <=> / ⇌，以及教材写法「=高温=」「==点燃==」（条件夹在等号中间）
  const ARROW = String.raw`(?:=+[^=\s$]{1,8}=+|===|=|→|->|<=>|⇌)`;
  const eqRe = new RegExp(String.raw`${FORM}(?:\s\+\s${FORM})*\s*${ARROW}\s*(?:\[[^\]]*\]\s*)?${FORM}(?:\s\+\s${FORM})*`, 'g');
  const toCe = (m: string) =>
    m
      .replace(/=+([^=\s$]{1,8})=+/, (_, c: string) => `->[${c === '△' ? '\\Delta' : c}]`)
      .replace(/===|=|→/g, '->')
      .replace(/⇌/g, '<=>');
  const fRe = new RegExp(String.raw`(?<![A-Za-z0-9_\\{])${FORM}(?![A-Za-z0-9_}])`, 'g');
  const good = (t: string) => {
    const core = t.replace(/^\d+/, '');
    if (COMMON_SPECIES.includes(core)) return true;
    if (!/\d/.test(core) || !/[A-Z]/.test(core)) return false;
    try {
      // 至少两种元素（「P2」「A1」这类点名、编号不包）
      return Object.keys(parseFormula(core).atoms).length >= 2 && /[A-Z][a-z]?\d/.test(core);
    } catch {
      return false;
    }
  };
  return parts
    .map((seg, i) => {
      if (i % 2 === 1) return seg;
      let out = seg.replace(eqRe, (m) => {
        try {
          parseEquation(toCe(m).replace(/\\Delta/g, '△'));
          return `$\\ce{${toCe(m)}}$`;
        } catch {
          return m;
        }
      });
      out = out
        .split(/(\$[^$\n]+?\$)/)
        .map((s2, j) => (j % 2 === 1 ? s2 : s2.replace(fRe, (t) => (good(t) ? `$\\ce{${t}}$` : t))))
        .join('');
      return out;
    })
    .join('');
}
