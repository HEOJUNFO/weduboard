// 综合题 / 按知识点出题：从白板收集来源（题卡、原题），交给 genSession.startCompose。
import { store } from '../board/store';
import { letter, sourceKeyOf, sourceLetters } from '../cards/provenance';
import { confirmedOfSource } from '../figures/ai/boardFigureOps';
import { findSourceFigure } from '../figures/ai/boardFigure';
import { buildCompose, sourceFromConfirmed, sourceFromQuestion, type ComposeSourceInput } from './compose';
import { startCompose } from './genSession';
import type { GenParams } from './types';

export interface SourceChoice {
  kind: 'card' | 'source';
  /** 题卡 id，或原题来源键（sourceKeyOf） */
  id: string;
  label: string;
  excerpt: string;
}

/** 可作为来源的题卡与原题（原题 = 有识别结果的板书来源，字母与白板标签一致）。 */
export function sourceChoices(): SourceChoice[] {
  const cards = store.board.cards.filter((c) => !c.demo && !c.tutorial);
  const letters = sourceLetters(cards);
  const out: SourceChoice[] = cards.map((c) => ({ kind: 'card', id: c.id, label: `题卡 ${store.board.cards.indexOf(c) + 1}`, excerpt: c.question.stem.slice(0, 60) }));
  const seen = new Set<string>();
  for (const c of cards) {
    const key = sourceKeyOf(c.source?.elementIds);
    if (!key || seen.has(key) || !store.getElements(c.source!.elementIds).length) continue;
    seen.add(key);
    const text = c.source!.confirmed.regions.map((r) => r.content).join(' ').slice(0, 60);
    out.push({ kind: 'source', id: key, label: `原题 ${letters.get(key) ?? letter(seen.size - 1)}`, excerpt: text });
  }
  return out;
}

/** 来源题 → 请求里的 sources（题卡在前、原题在后，与 labels 顺序一致）。 */
export function gatherSources(cardIds: readonly string[], sourceKeys: readonly string[]): { sources: ComposeSourceInput[]; labels: string[]; cardIds: string[]; sourceKeys: string[] } {
  const choices = sourceChoices();
  const labelOf = (kind: SourceChoice['kind'], id: string) => choices.find((c) => c.kind === kind && c.id === id)?.label ?? '来源';
  const sources: ComposeSourceInput[] = [];
  const labels: string[] = [];
  const ids: string[] = [];
  const keys: string[] = [];
  for (const id of cardIds) {
    const c = store.getCard(id);
    if (!c) continue;
    sources.push(sourceFromQuestion(c.question));
    labels.push(labelOf('card', id));
    ids.push(id);
  }
  for (const key of sourceKeys) {
    const elIds = key.split('|');
    const conf = confirmedOfSource(elIds);
    if (!conf) continue;
    const fig = findSourceFigure(store.board.elements, elIds);
    sources.push(sourceFromConfirmed(conf, fig?.figure.spec ? { spec: fig.figure.spec, summary: fig.figure.summary } : undefined));
    labels.push(labelOf('source', key));
    keys.push(key);
  }
  return { sources, labels, cardIds: ids, sourceKeys: keys };
}

/** 当前视口的世界坐标范围（「知识点」框落在这里）。 */
export function viewBox() {
  const vp = store.board.viewport;
  const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const h = typeof window !== 'undefined' ? window.innerHeight : 800;
  return { minX: vp.x, minY: vp.y, maxX: vp.x + w / vp.zoom, maxY: vp.y + h / vp.zoom };
}

export function runCompose(o: {
  points: string[];
  cardIds: string[];
  sourceKeys: string[];
  synthesis: boolean;
  params: GenParams;
  extra: string;
  bankRefs?: { ids?: string[]; autoMatch?: boolean };
}): { ok: true } | { ok: false; error: string } {
  const g = gatherSources(o.cardIds, o.sourceKeys);
  const b = buildCompose(o.points, g.sources, o.synthesis);
  if (!b.ok) return b;
  const started = startCompose({
    req: b.req,
    cardIds: g.cardIds,
    sourceKeys: g.sourceKeys,
    labels: g.labels,
    params: o.params,
    extra: o.extra,
    view: viewBox(),
    ...(o.bankRefs ? { bankRefs: o.bankRefs } : {}),
  });
  return started ? { ok: true } : { ok: false, error: '还有未处理的草稿或进行中的出题' };
}
