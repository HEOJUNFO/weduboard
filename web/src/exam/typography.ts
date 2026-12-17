// 试卷字号（纯逻辑，check:ux 验证）。随试卷保存在 paper.typography；纸面预览、分页与 PDF 都经 resolveTypography 取同一份字号。
// - base：基准字号（px，96dpi 下 15px ≈ 小四/11pt），有预设（小 / 标准 / 大 / 特大）也可以 0.5px 微调；
// - 其余各项可单独设置（标题、副标题与卷头信息、大题标题、题干、选项、答案与解析），没设置的按基准等比例推算。
// 旧试卷没有 typography → 标准（与升级前完全相同的字号）。

export const FONT_BASE_DEFAULT = 15;
export const FONT_BASE_MIN = 11;
export const FONT_BASE_MAX = 24;
export const FONT_PART_MIN = 9;
export const FONT_PART_MAX = 40;
export const FONT_STEP = 0.5;

export const FONT_PRESETS = [
  { id: 'small', label: '小', base: 13 },
  { id: 'normal', label: '标准', base: 15 },
  { id: 'large', label: '大', base: 17 },
  { id: 'xlarge', label: '特大', base: 19 },
] as const;

export const FONT_PARTS = ['title', 'subtitle', 'heading', 'stem', 'option', 'answer'] as const;
export type FontPart = (typeof FONT_PARTS)[number];
export const FONT_PART_LABEL: Record<FontPart, string> = {
  title: '试卷标题',
  subtitle: '副标题与卷头信息',
  heading: '大题标题',
  stem: '题干',
  option: '选项',
  answer: '答案与解析（教师版）',
};
/** 各项相对基准的比例（基准 15 时：标题 22、副标题 15、卷头信息 13、大题标题 16、题干 15、选项 15、答案 14 —— 与升级前相同） */
const RATIO: Record<FontPart, number> = { title: 22 / 15, subtitle: 1, heading: 16 / 15, stem: 1, option: 1, answer: 14 / 15 };

export interface PaperTypography {
  base: number;
  /** 单独设置的项（未设置 = 跟随基准） */
  parts?: Partial<Record<FontPart, number>>;
}

export interface ResolvedTypography {
  base: number;
  title: number;
  subtitle: number;
  /** 卷头的考试时间、满分、说明、填写栏 */
  info: number;
  heading: number;
  stem: number;
  option: number;
  answer: number;
  /** 题型/分值等小字 */
  meta: number;
  /** 学生版答题空白的行高 */
  lineGap: number;
  /** 相对标准字号的比例（题号缩进、间距随之缩放） */
  scale: number;
}

const half = (v: number) => Math.round(v * 2) / 2;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 规范化（旧数据、脏值）：base 夹到 11–24 并取 0.5 的倍数；各项夹到 9–40，非数字的项丢弃。 */
export function normalizeTypography(raw: unknown): PaperTypography {
  const r = raw as Partial<PaperTypography> | null | undefined;
  const base = typeof r?.base === 'number' && Number.isFinite(r.base) ? clamp(half(r.base), FONT_BASE_MIN, FONT_BASE_MAX) : FONT_BASE_DEFAULT;
  const parts: Partial<Record<FontPart, number>> = {};
  if (r?.parts && typeof r.parts === 'object')
    for (const k of FONT_PARTS) {
      const v = (r.parts as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isFinite(v)) parts[k] = clamp(half(v), FONT_PART_MIN, FONT_PART_MAX);
    }
  return Object.keys(parts).length ? { base, parts } : { base };
}

export function resolveTypography(raw: unknown): ResolvedTypography {
  const t = normalizeTypography(raw);
  const part = (k: FontPart) => t.parts?.[k] ?? half(t.base * RATIO[k]);
  const scale = t.base / FONT_BASE_DEFAULT;
  return {
    base: t.base,
    title: part('title'),
    subtitle: part('subtitle'),
    info: Math.max(FONT_PART_MIN, half(part('subtitle') * (13 / 15))),
    heading: part('heading'),
    stem: part('stem'),
    option: part('option'),
    answer: part('answer'),
    meta: Math.max(FONT_PART_MIN, half(part('stem') - 3)),
    lineGap: Math.round(28 * Math.max(part('stem'), 12) / FONT_BASE_DEFAULT),
    scale,
  };
}

/** 当前基准对应的预设（微调过则 null）。 */
export function presetOf(t: PaperTypography | undefined): (typeof FONT_PRESETS)[number] | null {
  const b = normalizeTypography(t).base;
  return FONT_PRESETS.find((p) => p.base === b) ?? null;
}

/** 基准 ± 微调一步。 */
export function stepBase(t: PaperTypography | undefined, dir: 1 | -1): PaperTypography {
  const n = normalizeTypography(t);
  return { ...n, base: clamp(n.base + dir * FONT_STEP, FONT_BASE_MIN, FONT_BASE_MAX) };
}

/** 设置 / 清除（v = null，回到跟随基准）某一项。 */
export function setPart(t: PaperTypography | undefined, k: FontPart, v: number | null): PaperTypography {
  const n = normalizeTypography(t);
  const parts = { ...(n.parts ?? {}) };
  if (v === null) delete parts[k];
  else parts[k] = clamp(half(v), FONT_PART_MIN, FONT_PART_MAX);
  return normalizeTypography({ base: n.base, parts });
}

/** 字号的简短说明（顶栏按钮上）：「字号 标准」「字号 16」「字号 大 · 单独 2 项」 */
export function typographyLabel(t: PaperTypography | undefined): string {
  const n = normalizeTypography(t);
  const p = presetOf(n);
  const k = Object.keys(n.parts ?? {}).length;
  return `字号 ${p ? p.label : n.base}${k ? ` · 单独 ${k} 项` : ''}`;
}
