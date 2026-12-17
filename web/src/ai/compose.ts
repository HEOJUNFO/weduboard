// 按知识点出题 / 综合题（纯逻辑，check:ux 验证）：组装请求、来源题的配图描述、「知识点」来源框的位置。
// - 没有来源题 → kind = knowledge（至少 1 个知识点）；
// - 有来源题（题卡或原题）→ kind = synthesis（来源题 + 知识点合计至少 2 个）。
import type { ConfirmedUnderstanding, Question, QuestionType } from './types';
import { normalizeKnowledgePoints } from './knowledge';
import { describeSpec, sourceStem } from '../figures/ai/boardFigure';
import type { FigureSpec } from '../figures/ai/dsl';

export const MAX_SOURCES = 6;
export const MAX_POINTS = 8;

export interface ComposeSourceInput {
  type: QuestionType;
  stem: string;
  options: { label: string; text: string }[];
  knowledgePoints: string[];
  figure: string;
}

export interface ComposeRequest {
  kind: 'knowledge' | 'synthesis';
  points: string[];
  sources: ComposeSourceInput[];
}

/** 一张题卡作为综合题来源：题干、选项、知识点；有 AI 题图时附上它的绘图描述（文字）。不含答案与解析。 */
export function sourceFromQuestion(q: Pick<Question, 'type' | 'stem' | 'options' | 'knowledgePoints' | 'figure'>): ComposeSourceInput {
  const spec = (q.figure?.image as { ai?: { spec?: FigureSpec; summary?: string } } | undefined)?.ai;
  return {
    type: q.type,
    stem: q.stem.slice(0, 3000),
    options: q.options.slice(0, 6).map((o) => ({ label: o.label.slice(0, 4), text: o.text.slice(0, 800) })),
    knowledgePoints: normalizeKnowledgePoints(q.knowledgePoints, 6),
    figure: spec?.spec ? describeSpec(spec.spec, spec.summary ?? '', 1500) : '',
  };
}

/** 一段原题（识别确认后的文字）作为综合题来源；figureSpec 为原题配图。 */
export function sourceFromConfirmed(c: Pick<ConfirmedUnderstanding, 'regions' | 'topics'>, figure?: { spec: FigureSpec; summary: string }): ComposeSourceInput {
  return {
    type: '解答',
    stem: (sourceStem(c) || '（原题）').slice(0, 3000),
    options: [],
    knowledgePoints: normalizeKnowledgePoints(c.topics, 6),
    figure: figure ? describeSpec(figure.spec, figure.summary, 1500) : '',
  };
}

export type ComposeBuild = { ok: true; req: ComposeRequest } | { ok: false; error: string };

/** synthesis = true：只有知识点时也按「综合题」出（多个知识点融合成一道题）。 */
export function buildCompose(points: readonly string[], sources: readonly ComposeSourceInput[], synthesis = false): ComposeBuild {
  const pts = normalizeKnowledgePoints(points, MAX_POINTS);
  if (sources.length > MAX_SOURCES) return { ok: false, error: `综合题最多选 ${MAX_SOURCES} 道来源题` };
  if (!sources.length && synthesis) {
    if (pts.length < 2) return { ok: false, error: '综合题至少需要 2 个知识点（或再选来源题）' };
    return { ok: true, req: { kind: 'synthesis', points: pts, sources: [] } };
  }
  if (!sources.length) {
    if (!pts.length) return { ok: false, error: '请至少选择或输入 1 个知识点' };
    return { ok: true, req: { kind: 'knowledge', points: pts, sources: [] } };
  }
  if (sources.length + pts.length < 2) return { ok: false, error: '综合题至少需要 2 个来源：再选一道题，或加一个知识点' };
  return { ok: true, req: { kind: 'synthesis', points: pts, sources: [...sources] } };
}

/** 来源题配图描述的合并文字（存到题卡上，之后为综合题 AI 生图时作为图形条件）。 */
export function figureContextOf(sources: readonly ComposeSourceInput[], max = 800): string {
  const s = sources
    .map((x, i) => (x.figure ? `来源${i + 1}：${x.figure}` : ''))
    .filter(Boolean)
    .join('\n');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** 「知识点」来源框：放在第一张落点卡片左侧（与原题锚框同样的出线规则），宽度按知识点文字估算。 */
export function knowledgeFrame(firstSlot: { x: number; y: number }, points: readonly string[], gap = 96): { x: number; y: number; w: number; h: number } {
  const chars = points.slice(0, 4).reduce((a, p) => a + p.length, 0);
  const w = Math.min(320, Math.max(150, 40 + chars * 14 + Math.max(0, points.length - 1) * 18));
  const h = 32 + Math.ceil(points.length / 2) * 26;
  return { x: firstSlot.x - gap - w, y: firstSlot.y, w, h };
}

/** 题卡头部「出处」标签的文字。 */
export function composeLabel(kind: 'knowledge' | 'synthesis', points: readonly string[], sourceCount: number): string {
  if (kind === 'synthesis') return sourceCount ? `综合 ${sourceCount} 题${points.length ? ` + ${points.length} 知识点` : ''}` : `综合 ${points.length} 知识点`;
  return points.length === 1 ? `知识点 · ${points[0]}` : `知识点 · ${points.length} 个`;
}
