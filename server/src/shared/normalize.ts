// 识别结果与生成结果的学科规范化（前后端共用）。
// - 识别：化学纠正常见物质的 0/O、大小写混淆；物理规范单位写法（m/s2 → m/s²、Kg → kg）；
// - 生成：化学把裸写的化学式 / 方程式包成 $\ce{…}$，题卡与 PDF 上下标正确。
import { normalizeChemText, wrapBareFormulas } from './chem.js';
import { subjectOf } from './subjects.js';
import { normalizeUnitsText } from './units.js';

export function normalizeRecognized(subject: unknown, text: string): string {
  const id = subjectOf(subject);
  if (id === 'chemistry') return normalizeChemText(text);
  if (id === 'physics') return normalizeUnitsText(text);
  return text;
}

export function normalizeGenerated(subject: unknown, text: string): string {
  return subjectOf(subject) === 'chemistry' ? wrapBareFormulas(text) : text;
}
