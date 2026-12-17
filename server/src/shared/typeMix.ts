// 多题型出题的分配规则（无依赖，前后端共用同一份源码：web/src/ai/typeMix.ts 直接转出）。
//
// 规则（轮转）：按固定顺序（shared/subjects.ts 的 QUESTION_TYPES：单选 → 多选 → 填空 → 判断 → 实验 → … → 计算）排好老师选中的题型，第 i 题用第 (i mod k) 个。
//   例：选「单选、填空」、共 3 道 → 单选、填空、单选（2 单选 · 1 填空）；
//       选 3 种、共 2 道 → 只出前两种（单选在前），第三种这次不出——界面会把分配写清楚。
// 这样每种题型的数量最多相差 1，且靠前（更基础）的题型先得到名额；同样的参数总得到同样的分配，便于老师预期。
import { QUESTION_TYPES } from './subjects.js';

export const ALL_TYPES = QUESTION_TYPES;
export type MixType = (typeof ALL_TYPES)[number];
export type TypeMixMap = Partial<Record<MixType, number>>;

/** 规范化选中的题型：去重、去掉非法值、按固定顺序；为空时退回 fallback（旧参数只有单个 type）。 */
export function normalizeTypes(types: readonly unknown[] | undefined | null, fallback: MixType): MixType[] {
  const set = new Set((types ?? []).filter((t): t is MixType => (ALL_TYPES as readonly unknown[]).includes(t)));
  const out = ALL_TYPES.filter((t) => set.has(t));
  return out.length ? out : [fallback];
}

/** 规范化各题型精确数量映射（过滤非法题型与 ≤0 的项，按固定题型顺序排列）。 */
export function normalizeTypeMix(mix: Record<string, unknown> | undefined | null): TypeMixMap {
  const out: TypeMixMap = {};
  if (!mix || typeof mix !== 'object') return out;
  for (const t of ALL_TYPES) {
    const n = Math.floor(Number((mix as Record<string, unknown>)[t]) || 0);
    if (n > 0) out[t] = n;
  }
  return out;
}

/** 第 i 题的题型清单（长度 = count）。 */
export function typePlan(types: readonly MixType[], count: number): MixType[] {
  const ts = types.length ? types : (['单选'] as MixType[]);
  const n = Math.max(0, Math.floor(count) || 0);
  return Array.from({ length: n }, (_, i) => ts[i % ts.length]);
}

/**
 * 解析整批出题的逐题题型清单：
 * - 若提供了显式各题型数量映射 typeMix（如 { '单选': 1, '解答': 2 }），严格按固定题型顺序展开；
 * - 否则兼容旧参数：按 types + count 轮转分配（typePlan）。
 */
export function resolveTypePlan(
  p: { type: MixType; types?: readonly unknown[] | null; typeMix?: Record<string, unknown> | null; count: number },
  totalOverride?: number,
): MixType[] {
  const total = Math.max(0, Math.floor(totalOverride ?? p.count) || 0);
  if (total === 0) return [];
  const mix = normalizeTypeMix(p.typeMix);
  const entries = ALL_TYPES.map((t) => [t, mix[t] ?? 0] as [MixType, number]).filter(([, k]) => k > 0);
  if (entries.length > 0) {
    const out: MixType[] = [];
    for (const [t, k] of entries) {
      for (let i = 0; i < k && out.length < total; i++) out.push(t);
    }
    if (out.length === total) return out;
    const ts = entries.map(([t]) => t);
    while (out.length < total) out.push(ts[out.length % ts.length]);
    return out;
  }
  return typePlan(normalizeTypes(p.types, p.type), total);
}

/** 把任意参数规范成「每个已选题型 ≥ 1 题、总和 ≤ maxCount」的精确配额映射，避免选了 N 种题型却总题数 < N。 */
export function paramsTypeMix(
  p: { type: MixType; types?: readonly unknown[] | null; typeMix?: Record<string, unknown> | null; count: number },
  maxCount = 5,
): TypeMixMap {
  const cap = Math.max(1, Math.floor(maxCount) || 5);
  const raw = normalizeTypeMix(p.typeMix);
  const rawEntries = ALL_TYPES.filter((t) => (raw[t] ?? 0) > 0).map((t) => [t, raw[t]!] as [MixType, number]);
  if (rawEntries.length > 0) {
    const map: TypeMixMap = {};
    let sum = 0;
    for (const [t, k] of rawEntries) {
      if (Object.keys(map).length >= cap) break;
      map[t] = Math.max(1, Math.min(k, cap));
      sum += map[t]!;
    }
    while (sum > cap) {
      const biggest = ALL_TYPES.filter((t) => (map[t] ?? 0) > 1).sort((a, b) => (map[b] ?? 0) - (map[a] ?? 0))[0];
      if (!biggest) break;
      map[biggest] = map[biggest]! - 1;
      sum--;
    }
    return map;
  }
  const ts = normalizeTypes(p.types, p.type).slice(0, cap);
  const count = Math.max(ts.length, Math.min(cap, Math.floor(p.count) || ts.length));
  const plan = typePlan(ts, count);
  const out: TypeMixMap = {};
  for (const [t, k] of typeCounts(plan)) out[t] = k;
  return out;
}

/** 各题型数量（按固定顺序，只列 > 0 的）。 */
export function typeCounts(plan: readonly MixType[]): [MixType, number][] {
  return ALL_TYPES.map((t) => [t, plan.filter((x) => x === t).length] as [MixType, number]).filter(([, k]) => k > 0);
}

/** 「2 单选 · 1 填空」；只有一种题型时就是「单选」。 */
export function planLabel(plan: readonly MixType[]): string {
  const c = typeCounts(plan);
  if (c.length <= 1) return c[0]?.[0] ?? '';
  return c.map(([t, k]) => `${k} ${t}`).join(' · ');
}
