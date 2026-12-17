// 学科注册表：与后端共用同一份源码（server/src/shared/subjects.ts）。
export * from '../../../server/src/shared/subjects.js';

import { SUBJECTS, subjectFromText, typesForSubject, normalizeG, type SubjectId } from '../../../server/src/shared/subjects.js';
import type { GenParams } from '../ai/types';

/**
 * 出题参数按学科调整：学科名写成该学科（老师改成「高中物理」这类写法保留），题型收窄到学科可用的题型，
 * 物理补上 g（默认 10），其他学科去掉 g。
 */
export function paramsForSubject<P extends GenParams>(p: P, subject: SubjectId): P {
  const cfg = SUBJECTS[subject];
  const keepName = subjectFromText(p.subject) === subject && p.subject.trim();
  const types = typesForSubject(p.types ?? [p.type], subject);
  let nextTypeMix = p.typeMix;
  let nextCount = p.count;
  if (p.typeMix) {
    const kept: Partial<Record<(typeof types)[number], number>> = {};
    let sum = 0;
    for (const t of types) {
      const n = p.typeMix[t];
      if (n && n > 0) {
        kept[t] = n;
        sum += n;
      }
    }
    if (sum > 0) {
      nextTypeMix = kept;
      nextCount = sum;
    } else {
      const c = Math.max(1, Math.min(5, Math.floor(p.count) || 1));
      nextTypeMix = { [types[0]]: c };
      nextCount = c;
    }
  }
  const next = {
    ...p,
    subject: keepName ? p.subject : cfg.label,
    type: types[0],
    types,
    count: nextCount,
    ...(nextTypeMix ? { typeMix: nextTypeMix } : {}),
  } as P;
  if (cfg.hasG) next.g = normalizeG(p.g) ?? 10;
  else delete next.g;
  return next;
}
