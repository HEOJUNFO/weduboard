// 多题型出题：分配规则与后端共用同一份源码（server/src/shared/typeMix.ts，规则写在那里）。
import {
  ALL_TYPES,
  normalizeTypeMix,
  normalizeTypes,
  paramsTypeMix,
  planLabel,
  resolveTypePlan,
  type MixType,
  type TypeMixMap,
} from '../../../server/src/shared/typeMix.js';
import type { GenParams, QuestionType } from './types';

export {
  ALL_TYPES,
  normalizeTypeMix,
  normalizeTypes,
  paramsTypeMix,
  planLabel,
  resolveTypePlan,
  typeCounts,
  typePlan,
  type TypeMixMap,
} from '../../../server/src/shared/typeMix.js';

/** 参数里选中的题型（优先取显式 typeMix 键；旧参数只有 type → [type]）。 */
export function selectedTypes(p: Pick<GenParams, 'type' | 'types' | 'typeMix'>): QuestionType[] {
  const mix = normalizeTypeMix(p.typeMix);
  const fromMix = ALL_TYPES.filter((t) => (mix[t] ?? 0) > 0) as QuestionType[];
  if (fromMix.length) return fromMix;
  return normalizeTypes(p.types, p.type as MixType) as QuestionType[];
}

/** 改题型：至少保留一种；type 同步为第一种（兼容只认 type 的旧代码与旧服务端）。 */
export function withTypes<P extends Pick<GenParams, 'type' | 'types' | 'typeMix'>>(p: P, types: readonly QuestionType[]): P {
  const ts = normalizeTypes(types, p.type as MixType) as QuestionType[];
  const next = { ...p, type: ts[0], types: ts };
  delete next.typeMix;
  return next;
}

/** 切换某个题型（旧接口兼容：最后一种不能取消）。 */
export function toggleType<P extends Pick<GenParams, 'type' | 'types' | 'typeMix'>>(p: P, t: QuestionType): P {
  const cur = selectedTypes(p);
  const next = cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t];
  return next.length ? withTypes(p, next) : p;
}

/** 按精确各题型数量映射更新参数（自动同步 type、types、typeMix 与 count，确保每个已选题型 ≥ 1 且总和 ≤ maxCount）。 */
export function withTypeMix<P extends Pick<GenParams, 'type' | 'types' | 'typeMix' | 'count'>>(
  p: P,
  mix: Partial<Record<QuestionType, number>>,
  maxCount = 5,
): P {
  const cap = Math.max(1, Math.floor(maxCount) || 5);
  const clean = paramsTypeMix({ type: p.type as MixType, types: p.types, typeMix: mix, count: p.count }, cap);
  const ts = ALL_TYPES.filter((t) => (clean[t] ?? 0) > 0) as QuestionType[];
  if (!ts.length) {
    const fb = p.type as QuestionType;
    return { ...p, type: fb, types: [fb], typeMix: { [fb]: 1 }, count: 1 };
  }
  const total = ts.reduce((s, t) => s + (clean[t] ?? 0), 0);
  return { ...p, type: ts[0], types: ts, typeMix: clean, count: total };
}

/**
 * 切换某个题型并联动数量（先选择题型，再配数量）：
 * - 取消某题型：移除其配额并自动扣减总数（至少保留一种）；
 * - 新增某题型：默认配 1 题；若当前总数已达上限，自动从题数 > 1 的题型扣 1 题腾出名额；
 *   若已选满 maxCount 种题型，不再新增。
 */
export function toggleTypeInMix<P extends Pick<GenParams, 'type' | 'types' | 'typeMix' | 'count'>>(
  p: P,
  t: QuestionType,
  maxCount = 5,
): P {
  const cap = Math.max(1, Math.floor(maxCount) || 5);
  const mix: TypeMixMap = { ...paramsTypeMix(p as Parameters<typeof paramsTypeMix>[0], cap) };
  const keys = ALL_TYPES.filter((k) => (mix[k] ?? 0) > 0);
  if ((mix[t as MixType] ?? 0) > 0) {
    if (keys.length <= 1) return p;
    delete mix[t as MixType];
    return withTypeMix(p, mix, cap);
  }
  if (keys.length >= cap) return p;
  const curSum = keys.reduce((s, k) => s + (mix[k] ?? 0), 0);
  if (curSum >= cap) {
    const donor = keys.filter((k) => (mix[k] ?? 0) > 1).sort((a, b) => (mix[b] ?? 0) - (mix[a] ?? 0))[0];
    if (!donor) return p;
    mix[donor] = mix[donor]! - 1;
  }
  mix[t as MixType] = 1;
  return withTypeMix(p, mix, cap);
}

/** 调整单个已选题型的数量（保持在 [1, 剩余上限] 内，自动汇总总题数）。 */
export function setTypeCountInMix<P extends Pick<GenParams, 'type' | 'types' | 'typeMix' | 'count'>>(
  p: P,
  t: QuestionType,
  nextCount: number,
  maxCount = 5,
): P {
  const cap = Math.max(1, Math.floor(maxCount) || 5);
  const mix: TypeMixMap = { ...paramsTypeMix(p as Parameters<typeof paramsTypeMix>[0], cap) };
  if (!(mix[t as MixType] ?? 0)) return p;
  const otherSum = ALL_TYPES.filter((k) => k !== (t as MixType)).reduce((s, k) => s + (mix[k] ?? 0), 0);
  const maxForType = Math.max(1, cap - otherSum);
  mix[t as MixType] = Math.max(1, Math.min(maxForType, Math.floor(nextCount) || 1));
  return withTypeMix(p, mix, cap);
}

/** 仅按总题数增减（用于投屏精简步进器）：不丢弃任何已选题型，最小为已选题型数。 */
export function setTotalCountInMix<P extends Pick<GenParams, 'type' | 'types' | 'typeMix' | 'count'>>(
  p: P,
  nextTotal: number,
  maxCount = 5,
): P {
  const cap = Math.max(1, Math.floor(maxCount) || 5);
  const mix: TypeMixMap = { ...paramsTypeMix(p as Parameters<typeof paramsTypeMix>[0], cap) };
  const keys = ALL_TYPES.filter((k) => (mix[k] ?? 0) > 0);
  const target = Math.max(keys.length, Math.min(cap, Math.floor(nextTotal) || keys.length));
  let sum = keys.reduce((s, k) => s + (mix[k] ?? 0), 0);
  while (sum < target) {
    const pick = [...keys].sort((a, b) => (mix[a] ?? 0) - (mix[b] ?? 0))[0];
    mix[pick] = (mix[pick] ?? 0) + 1;
    sum++;
  }
  while (sum > target) {
    const pick = keys.filter((k) => (mix[k] ?? 0) > 1).sort((a, b) => (mix[b] ?? 0) - (mix[a] ?? 0))[0];
    if (!pick) break;
    mix[pick] = mix[pick]! - 1;
    sum--;
  }
  return withTypeMix(p, mix, cap);
}

/** 本批分配说明：「2 单选 · 1 填空」；只有一种题型时就是题型名。 */
export function mixLabel(p: Pick<GenParams, 'type' | 'types' | 'typeMix' | 'count'>): string {
  return planLabel(resolveTypePlan(p as Parameters<typeof resolveTypePlan>[0], p.count));
}
