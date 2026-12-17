// 白板上的 AI 图（纯逻辑，check:ux 验证）：
// - 原题配图：用原题（识别并确认过的题干）组装 AI 生图请求，图放在原题旁边；
// - 手绘转图：用老师圈选的草图快照 + 图旁文字组装请求，结果可替换草图 / 放在旁边 / 设为题卡题图；
// - 生成新题时把原题配图的绘图描述转成一段文字，作为「已确认的图形」上下文发给 AI。
// 绘图描述语言、校验、几何一致性检查与题卡 AI 生图是同一套（server/src/figure，经 ./dsl 转出）。
import type { FigureRequestInput } from '../../ai/api';
import type { ConfirmedUnderstanding, QuestionType } from '../../ai/types';
import type { BoardElement, ImageEl, TextEl } from '../../board/types';
import { placeColumn, hits, type Box } from '../../cards/layout';
import { analyzeFigure, type FigureIssue, type FigureSpec } from './dsl';
import { FIGURE_INSTRUCTION_MAX, normalizeInstruction } from './aiFigure';

/** 白板图片元素上的 AI 图信息（原题配图 / 手绘转图）。存在板书 JSON 里，图片本体仍是普通资源。 */
export interface BoardFigureMeta {
  origin: 'ai-source' | 'sketch';
  engine?: 'spec' | 'image';
  spec?: FigureSpec;
  prompt?: string;
  model?: string;
  summary: string;
  assumptions: string[];
  issues: string[];
  /** 原题配图：原题笔迹的元素 id */
  sourceIds?: string[];
  /** 手绘转图：草图快照的哈希（存在快照库，调整时再发送） */
  sketchHash?: string;
  nearbyText?: string;
  instruction?: string;
  generatedAt: number;
}

export const SKETCH_TEXT_MAX = 1500;
export const NEAR_RADIUS = 260;

interface BB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// ---------------- 手绘转图 ----------------

/** 草图旁的文字：选区内或包围盒外 radius 以内的文字元素，按阅读顺序（上→下、左→右），截断到上限。 */
export function nearbyText(elements: readonly BoardElement[], bbox: BB, selected: ReadonlySet<string>, radius = NEAR_RADIUS): string {
  const near = (t: TextEl) => {
    const cx = t.x + (t.w ?? 0) / 2;
    const cy = t.y + (t.h ?? 0) / 2;
    return cx >= bbox.minX - radius && cx <= bbox.maxX + radius && cy >= bbox.minY - radius && cy <= bbox.maxY + radius;
  };
  const texts = elements.filter((e): e is TextEl => e.kind === 'text' && (selected.has(e.id) || near(e)));
  texts.sort((a, b) => (Math.abs(a.y - b.y) < 12 ? a.x - b.x : a.y - b.y));
  const s = texts.map((t) => t.text.trim()).filter(Boolean).join('\n');
  return s.length > SKETCH_TEXT_MAX ? s.slice(0, SKETCH_TEXT_MAX - 1) + '…' : s;
}

export interface SketchRequestInput {
  requestId: string;
  image: string;
  nearbyText: string;
  subject: string;
  grade: string;
  instruction: string;
  previous?: FigureSpec;
}

export function buildSketchRequest(o: { requestId: string; image: string; nearbyText?: string; subject?: string; grade?: string; instruction?: string; previous?: FigureSpec }): SketchRequestInput {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(o.image)) throw new Error('草图快照必须是 PNG/JPEG/WebP 的 data URL');
  const t = (o.nearbyText ?? '').trim();
  return {
    requestId: o.requestId,
    image: o.image,
    nearbyText: t.length > SKETCH_TEXT_MAX ? t.slice(0, SKETCH_TEXT_MAX) : t,
    subject: (o.subject ?? '').slice(0, 20),
    grade: (o.grade ?? '').slice(0, 20),
    instruction: normalizeInstruction(o.instruction).slice(0, FIGURE_INSTRUCTION_MAX),
    ...(o.previous ? { previous: o.previous } : {}),
  };
}

export type BoardFigureCandidate = { ok: true; spec: FigureSpec; summary: string; assumptions: string[]; issues: FigureIssue[] } | { ok: false; message: string };

/**
 * 校验返回的绘图描述（与后端同一份代码）。手绘转图没有题干可比对数值（草图上的标注就是条件），按解析图规则检查；
 * 原题配图按题图规则（只能画题干给出的条件）。
 */
export function boardFigureCandidate(
  res: { cannotDraw: boolean; reason: string; summary: string; assumptions: string[]; spec?: unknown },
  mode: 'sketch' | 'source',
  givenText = '',
): BoardFigureCandidate {
  if (res.cannotDraw) return { ok: false, message: `AI 认为这张图无法用绘图描述表达：${res.reason || '未说明原因'}` };
  const a = analyzeFigure(res.spec, mode === 'sketch' ? { target: 'explanation' } : { target: 'stem', givenText });
  if (!a.spec || a.errors.length) return { ok: false, message: `AI 返回的绘图描述不合法，已丢弃：${a.errors.slice(0, 3).join('；')}` };
  return { ok: true, spec: a.spec, summary: (res.summary ?? '').slice(0, 300), assumptions: (res.assumptions ?? []).slice(0, 8).map((s) => s.slice(0, 200)), issues: a.issues };
}

// ---------------- 原题配图 ----------------

const CONTENT_KINDS = new Set(['text', 'formula', 'annotation', 'other']);

/** 原题题干：识别确认后的文字/公式区域按顺序拼接（老师点选的候选写进去）。 */
export function sourceStem(c: Pick<ConfirmedUnderstanding, 'regions'>): string {
  return c.regions
    .filter((r) => CONTENT_KINDS.has(r.kind) && r.content.trim())
    .map((r) => r.content.trim())
    .join('\n')
    .slice(0, 3000);
}

/** 原题的图形条件：图形/坐标图区域的描述 + 采纳 / 不采纳的属性。 */
export function sourceFigureConditions(c: Pick<ConfirmedUnderstanding, 'regions' | 'adoptedAssumptions' | 'rejectedAssumptions'>): string {
  const parts: string[] = [];
  const figs = c.regions.filter((r) => (r.kind === 'figure' || r.kind === 'graph') && r.content.trim()).map((r) => r.content.trim());
  if (figs.length) parts.push(`原题板书上的图形：${figs.join('；')}`);
  if (c.adoptedAssumptions.length) parts.push(`已采纳的条件：${c.adoptedAssumptions.join('；')}`);
  if (c.rejectedAssumptions.length) parts.push(`不得作为条件（图上不要画成这样）：${c.rejectedAssumptions.join('；')}`);
  const s = parts.join('\n');
  return s.length > 800 ? s.slice(0, 797) + '…' : s;
}

export function buildSourceFigureRequest(o: {
  requestId: string;
  confirmed: Pick<ConfirmedUnderstanding, 'regions' | 'adoptedAssumptions' | 'rejectedAssumptions' | 'topics'>;
  type?: QuestionType;
  subject?: string;
  grade?: string;
  instruction?: string;
  previous?: FigureSpec;
}): FigureRequestInput {
  const stem = sourceStem(o.confirmed) || sourceFigureConditions(o.confirmed) || '（原题题干）';
  return {
    requestId: o.requestId,
    target: 'stem',
    question: { type: o.type ?? '解答', stem, options: [], answer: '', explanation: '', knowledgePoints: o.confirmed.topics.slice(0, 6).map((t) => t.slice(0, 40)) },
    subject: (o.subject ?? '').slice(0, 20),
    grade: (o.grade ?? '').slice(0, 20),
    figureConditions: sourceFigureConditions(o.confirmed),
    instruction: normalizeInstruction(o.instruction),
    ...(o.previous ? { previous: o.previous } : {}),
  };
}

/**
 * 把绘图描述写成一段文字（给出题模型看的「已确认的图形」）：图的类型、各点坐标或构造、线段/角/记号与标注。
 * 不发图片，只发这段文字；长度有上限。
 */
export function describeSpec(spec: FigureSpec, summary = '', max = 1200): string {
  const kindName: Record<string, string> = { geometry: '平面几何图', coordinate: '坐标系图', solid: '立体图', numberline: '数轴', chart: '统计图', diagram: '示意图' };
  const lines: string[] = [`老师核对过的原题配图（${kindName[spec.kind] ?? spec.kind}）${summary ? `：${summary}` : ''}`];
  const pt = (p: (typeof spec.points)[number]) => {
    const r = p as Record<string, unknown>;
    if (r.at) return `${p.id}(${(r.at as unknown[]).join(',')})`;
    if (r.at3) return `${p.id}(${(r.at3 as unknown[]).join(',')})`;
    if (r.midpoint) return `${p.id}=${(r.midpoint as string[]).join('')}中点`;
    if (r.foot) return `${p.id}=${r.foot}到${(r.line as string[]).join('')}的垂足`;
    if (r.intersect) return `${p.id}=${(r.intersect as string[][]).map((l) => l.join('')).join('与')}的交点`;
    return p.id;
  };
  if (spec.points.length) lines.push(`点：${spec.points.map(pt).join('，')}`);
  const items = spec.items.map((it) => {
    const r = it as Record<string, unknown>;
    const lab = r.label ? `（标注 ${r.label}）` : '';
    switch (it.type) {
      case 'segment':
        return `线段${r.from}${r.to}${r.style === 'dashed' ? '（虚线）' : ''}${r.ticks ? `（等长记号${r.ticks}）` : ''}${r.parallel ? '（平行记号）' : ''}${lab}`;
      case 'polygon':
        return `多边形${(r.points as string[]).join('')}`;
      case 'angle':
        return `∠${r.from}${r.vertex}${r.to}${r.right ? '为直角（有直角符号）' : ''}${lab}`;
      case 'circle':
        return `以${r.center}为圆心的圆`;
      case 'function':
        return `函数 y=${r.expr}`;
      case 'line':
        return `直线${(r.through as string[]).join('')}`;
      case 'text':
        return `文字「${r.text}」`;
      case 'force':
        return `作用在${r.at}上的力${r.label ?? ''}（方向 ${r.angle}°）`;
      case 'component':
        return `电路元件 ${r.kind}（${r.from}${r.to} 之间）${lab}`;
      case 'pulley':
        return `${r.mount === 'top' ? '定' : ''}滑轮（圆心 ${r.center}）`;
      case 'lens':
        return `${r.kind === 'convex' ? '凸' : '凹'}透镜（光心 ${r.at}）`;
      case 'apparatus':
        return `实验装置 ${r.kind}${lab}`;
      case 'molecule': {
        const atoms = (r.atoms as { el?: string; label?: string }[]).map((a) => a.label ?? a.el ?? 'C');
        return `结构式（${atoms.length} 个原子：${atoms.slice(0, 12).join(' ')}）`;
      }
      default:
        return it.type;
    }
  });
  if (items.length) lines.push(`图元：${items.join('；')}`);
  const s = lines.join('\n');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** 某段原题的配图元素（图片元素上带 origin=ai-source 且来源相同）。 */
export function findSourceFigure(elements: readonly BoardElement[], sourceIds: readonly string[]): (ImageEl & { figure: BoardFigureMeta }) | null {
  const want = new Set(sourceIds);
  for (const el of elements) {
    if (el.kind !== 'image') continue;
    const f = (el as ImageEl & { figure?: BoardFigureMeta }).figure;
    if (!f || f.origin !== 'ai-source' || !f.sourceIds?.length) continue;
    // 来源相同；或这次圈选把原题和它的配图一起圈进来了（配图本身在选区里）
    if (want.has(el.id) || f.sourceIds.every((id) => want.has(id))) return el as ImageEl & { figure: BoardFigureMeta };
  }
  return null;
}

// ---------------- 摆放 ----------------

/** 图在白板上的显示尺寸：长边不超过 maxSide（世界坐标），保持比例。 */
export function displaySize(pxW: number, pxH: number, maxSide = 420): { w: number; h: number } {
  const w = Math.max(1, pxW);
  const h = Math.max(1, pxH);
  const k = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

const STEP = 32;

/**
 * 原题配图放在原题「下方」（左对齐），往下找第一处不与题卡、笔迹、其他图重叠的位置；
 * 下方太远（超过 maxDown）就改放在原题左侧一列（题卡都在右侧，不和出处连线打架）。
 */
export function placeBelow(anchor: Box, size: { w: number; h: number }, obstacles: readonly Box[], gap = 24, maxDown = 1600): Box {
  for (let dy = 0; dy <= maxDown; dy += STEP) {
    const b = { x: anchor.x, y: anchor.y + anchor.h + gap + dy, w: size.w, h: size.h };
    if (!obstacles.some((o) => hits(b, o, gap))) return b;
  }
  return placeColumn(anchor, [size.h], obstacles, { w: size.w, side: 'left' })[0];
}

/** 替换草图：结果按比例放进草图的包围盒（居中），不超出原草图范围。 */
export function fitInto(box: Box, size: { w: number; h: number }): Box {
  const k = Math.min(box.w / size.w, box.h / size.h);
  const w = size.w * k;
  const h = size.h * k;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** 放在草图旁边：右侧一列（与新题同样的避让规则）。 */
export function placeBeside(sketch: Box, size: { w: number; h: number }, obstacles: readonly Box[]): Box {
  return placeColumn(sketch, [size.h], obstacles, { w: size.w })[0];
}
