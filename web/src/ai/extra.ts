// 「额外要求」的纯逻辑检查（不依赖 DOM，可在 Node 下验证）。
// 规则：额外要求只是出题偏好。与结构化参数（题型、题数、难度）冲突时以结构化参数为准，并明确告诉老师；
// 疑似个人信息直接拦下，不发送。
import { EXTRA_MAX, type GenParams, type QuestionType } from './types';

export interface ExtraCheck {
  /** 阻止发送的问题 */
  errors: string[];
  /** 冲突提示：说明以哪个为准 */
  conflicts: string[];
  /** 其他提示 */
  notes: string[];
}

const TYPE_WORDS: [RegExp, QuestionType][] = [
  [/单选|单项选择/, '单选'],
  [/多选|多项选择|不定项/, '多选'],
  [/填空/, '填空'],
  [/判断题|判断对错|对错题/, '判断'],
  [/实验探究/, '实验探究'],
  [/(?<!探究)实验题/, '实验'],
  [/推断题/, '推断'],
  [/计算题/, '计算'],
  [/解答题|大题|证明题|简答题/, '解答'],
];

const CN_NUM: Record<string, number> = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export function normalizeExtra(s: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  return (s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, EXTRA_MAX);
}

export function checkExtra(raw: string | undefined, p: Pick<GenParams, 'type' | 'count' | 'difficulty'> & { types?: QuestionType[] }): ExtraCheck {
  const out: ExtraCheck = { errors: [], conflicts: [], notes: [] };
  const s = (raw ?? '').trim();
  if (!s) return out;
  if (s.length > EXTRA_MAX) out.errors.push(`额外要求最多 ${EXTRA_MAX} 字（现在 ${s.length} 字）`);

  // 个人信息：手机号、身份证号、「姓名：」「学号：」
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(s) || /(?<!\d)\d{17}[\dXx](?!\d)/.test(s) || /(姓名|学号|身份证|手机号|电话)\s*[:：]?\s*\S/.test(s))
    out.errors.push('额外要求里似乎有个人信息（姓名、学号、手机号、身份证号等）。请删除后再生成——额外要求会发送给 AI 服务。');

  // 题型
  const mentioned = new Set<QuestionType>();
  for (const [re, t] of TYPE_WORDS) if (re.test(s)) mentioned.add(t);
  // 多题型：只要提到的题型里有一个在选中范围内，就不算冲突
  const chosen = p.types?.length ? p.types : [p.type];
  const others = [...mentioned].filter((t) => !chosen.includes(t));
  if (others.length && !chosen.some((t) => mentioned.has(t))) {
    const cur = chosen.join('、');
    out.conflicts.push(`提到了「${others.join('、')}」，但上方题型是「${cur}」：按「${cur}」出题（题型以上方选择为准）。需要别的题型请改上方题型。`);
  }

  // 题数
  const m = /([0-9]{1,2}|[一两二三四五六七八九十])\s*(道|个|题)/.exec(s);
  if (m) {
    const k = /\d/.test(m[1]) ? Number(m[1]) : CN_NUM[m[1]];
    if (k && k !== p.count) out.conflicts.push(`提到了 ${k} 道题，但上方数量是 ${p.count}：按 ${p.count} 道生成（题数以上方「数量」为准，每批最多 5 道）。`);
  }

  // 难度
  const easy = /简单|容易|送分|低难度/.test(s);
  const hard = /难题|压轴|拔高|竞赛|较难|难一点|高难度/.test(s);
  if (easy && p.difficulty === '提高') out.conflicts.push('要求偏简单，但上方难度是「提高」：按「提高」出题（难度以上方选择为准，额外要求只做细化）。');
  if (hard && p.difficulty === '基础') out.conflicts.push('要求偏难，但上方难度是「基础」：按「基础」出题（难度以上方选择为准，额外要求只做细化）。');

  if (/忽略(以上|前面|之前)|ignore (all|previous)|system prompt|系统提示/i.test(s))
    out.notes.push('额外要求只作为出题偏好，不能改变安全规则、题目结构与审核流程。');
  return out;
}

export const EXTRA_PLACEHOLDER = '例如：侧重线面角；不用空间向量法；结合生活情境；答案保留根号形式。（请勿填写学生姓名等个人信息）';
