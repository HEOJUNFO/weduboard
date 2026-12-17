import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../board/useStore';
import { store } from '../board/store';
import type { Interaction } from '../board/interaction';
import { QuestionCardView } from './QuestionCardView';
import { sourceModified } from './cardOps';
import { useRegenBusy } from './regenBusy';
import { DraftLayer } from '../ai/DraftLayer';
import { ProvenanceLayer, type Hot } from './ProvenanceLayer';
import { lineage, sourceKeyOf, sourceLetters } from './provenance';
import { useHeightsVersion } from './heights';
import { autoReflow } from './arrange';
import { ui, useUi } from '../ui/uiStore';
import type { ViewEnv } from '../ui/display';
import { usePaperState } from '../exam/paperStore';
import { paperNumbers } from '../exam/basket';
import { alsoChildren, buildIndex, collapseInfo, depthMap, lineageMulti } from './tree';
import { toggleCollapsed } from './collapse';
import type { QuestionCard } from './types';
import { composeLabel } from '../ai/compose';

interface Props {
  env: ViewEnv;
  showLinks: boolean;
  aiReady: { ok: boolean; reason?: string };
  interactionRef: React.MutableRefObject<Interaction | null>;
  onEdit: (id: string) => void;
  onTree: (id: string) => void;
}

/** 题卡层：DOM 叠在画布之上，与画布共用世界坐标（translate + scale）。草稿题卡也画在这一层。 */
export function CardLayer({ env, showLinks, aiReady, interactionRef, onEdit, onTree }: Props) {
  const cards = useStore((s) => s.board.cards);
  const vp = useStore((s) => s.board.viewport);
  const boardId = useStore((s) => s.board.id);
  const elements = useStore((s) => s.board.elements); // 来源修改标记、连线来源端依赖元素
  const busy = useRegenBusy();
  const u = useUi();
  const paper = usePaperState().paper;
  const paperNos = useMemo(() => paperNumbers(paper, boardId), [paper, boardId]);
  const rootRef = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => buildIndex(cards), [cards]);
  const also = useMemo(() => alsoChildren(cards), [cards]);
  const depths = useMemo(() => depthMap(tree), [tree]);
  const numberOf = useMemo(() => new Map(cards.map((c, i) => [c.id, i + 1])), [cards]);
  // 收起：被收起节点的子孙题卡与它们的连线都不渲染（投屏同样隐藏）；题号保持原编号
  const fold = useMemo(() => collapseInfo(tree), [tree]);
  const visible = useMemo(() => (fold.hidden.size ? cards.filter((c) => !fold.hidden.has(c.id)) : cards), [cards, fold]);
  const present = env === 'present';
  const letters = useMemo(() => sourceLetters(cards), [cards]);
  // 悬停（鼠标/笔）或选中（菜单、检查器、继续出题浮层）的题卡：整条谱系加深
  const [hover, setHover] = useState<string | null>(null);
  const [hoverSrc, setHoverSrc] = useState<string | null>(null);
  const top = u.drawer[u.drawer.length - 1];
  const activeId = u.cardMenu ?? u.branchPop ?? (top?.kind === 'card' ? top.id : null);
  const focusId = hover ?? activeId;
  const hot: Hot | null = useMemo(() => {
    if (hoverSrc) {
      const roots = cards.filter((c) => !c.parentId && sourceKeyOf(c.source?.elementIds) === hoverSrc);
      const set = new Set<string>();
      for (const r of roots) for (const id of lineage(r.id, () => undefined, (x) => tree.children.get(x) ?? [])) set.add(id);
      return { cards: set, source: hoverSrc };
    }
    if (!focusId || !tree.byId.has(focusId)) return null;
    const set = lineageMulti(tree, focusId, also);
    const root = [...set].map((id) => tree.byId.get(id)!).find((c) => !c.parentId || !tree.byId.has(c.parentId));
    return { cards: set, source: root ? sourceKeyOf(root.source?.elementIds) || null : null };
  }, [hoverSrc, focusId, cards, tree, also]);
  const selSet = useMemo(() => new Set(u.cardSel), [u.cardSel]);
  // 换板：清掉多选（首次挂载不清）
  const prevBoard = useRef(boardId);
  useEffect(() => {
    if (prevBoard.current !== boardId) ui.setCardSel([]);
    prevBoard.current = boardId;
  }, [boardId]);
  const onHover = useCallback((id: string | null) => setHover(id), []);

  // 题卡实测高度变化（内容展开、换一道、题图加载）或题卡增减：题卡之间有重叠就让位（老师拖动过的不动）
  const hv = useHeightsVersion();
  useEffect(() => {
    const t = setTimeout(() => {
      autoReflow();
    }, 120);
    return () => clearTimeout(t);
  }, [hv, cards.length, fold]);

  // 题卡上的滚轮同样用于平移/缩放画布（并阻止浏览器页面缩放）
  useEffect(() => {
    const el = rootRef.current!;
    const onWheel = (e: WheelEvent) => interactionRef.current?.wheel(e);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [interactionRef]);

  return (
    <div ref={rootRef} className="card-layer">
      <div className="card-world" style={{ transform: `translate(${-vp.x * vp.zoom}px, ${-vp.y * vp.zoom}px) scale(${vp.zoom})` }}>
        {showLinks && <ProvenanceLayer cards={visible} elements={elements} zoom={vp.zoom} present={present} letters={letters} hot={hot} onHoverSource={setHoverSrc} />}
        {visible.map((c) => (
          <QuestionCardView
            key={c.id}
            card={c}
            index={(numberOf.get(c.id) ?? 1) - 1}
            env={env}
            showAnswers={u.showAnswers}
            modified={sourceModified(c)}
            busy={busy.has(c.id)}
            onEdit={onEdit}
            onTree={onTree}
            depth={depths.get(c.id) ?? 0}
            parentNo={c.parentId ? numberOf.get(c.parentId) : undefined}
            childCount={tree.children.get(c.id)?.length ?? 0}
            hiddenCount={fold.hiddenCount.get(c.id) ?? 0}
            onToggleCollapse={toggleCollapsed}
            paperNo={paperNos.get(c.id)}
            active={activeId === c.id}
            sourceTag={!c.parentId && c.source ? letters.get(sourceKeyOf(c.source.elementIds)) : undefined}
            lineage={hot ? (hot.cards.has(c.id) ? 'hot' : 'dim') : null}
            onHover={onHover}
            provTag={provTagOf(c)}
            selected={selSet.has(c.id)}
            alsoNos={c.alsoFrom?.length ? c.alsoFrom.map((id) => numberOf.get(id)).filter(Boolean).join('、') : undefined}
          />
        ))}
        <DraftLayer env={env} showAnswers={u.showAnswers} aiOk={aiReady.ok} />
      </div>
    </div>
  );
}

/** 按知识点 / 综合题 / 题库的出处标签（短文字，完整说明放 title）。 */
function provTagOf(c: QuestionCard): { kind: 'kp' | 'synth'; label: string; title: string } | undefined {
  if (c.gen?.mode === 'bank' && c.gen.bank) {
    const b = c.gen.bank;
    const modeText = b.mode === 'synthesis' ? '综合' : b.mode === 'style' ? '仿写' : '变式';
    return { kind: b.mode === 'synthesis' ? 'synth' : 'kp', label: `题库·${modeText}`, title: `来自题库（${modeText}）：${b.labels.join('、')}` };
  }
  const m = c.gen?.mode === 'compose' ? c.gen.compose : undefined;
  if (!m) return undefined;
  const title = `${composeLabel(m.kind, m.points, m.sources.length)}${m.points.length ? `：${m.points.join('、')}` : ''}${m.sources.length ? `\n来源：${m.sources.map((s) => s.label).join('、')}` : ''}`;
  return m.kind === 'synthesis' ? { kind: 'synth', label: '综合', title } : { kind: 'kp', label: '知识点', title };
}

export function cardCount() {
  return store.board.cards.length;
}
