// 草稿题卡层：生成的题流式落在选区（或父题）右侧，虚线、带「草稿」角标；批次条统一保留 / 丢弃 / 逐题审核 / 再出一批。
// 与题卡共用世界坐标（渲染在 card-world 里）。草稿只在内存中，不进撤销栈、不写自动保存。
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MathText } from '../ui/MathText';
import { screenToWorld } from '../board/camera';
import { live } from '../board/live';
import { store } from '../board/store';
import { Icon } from '../ui/icons';
import { QuestionFigureView } from '../figures/QuestionFigureView';
import { figureState } from '../figures/model';
import { usePeek } from '../ui/usePeek';
import { useLongPress } from '../ui/ContextMenu';
import { openDraftMenu } from '../ui/boardMenus';
import { ui, useUi } from '../ui/uiStore';
import { answerMode, type ViewEnv } from '../ui/display';
import { askChoice } from '../ui/ChoiceDialog';
import {
  cancelSession,
  closeSession,
  discardOne,
  generateNow,
  keepDrafts,
  moveSessionDraft,
  moveSessionFrame,
  moveSessionSlot,
  regenerateDraft,
  setDraftReviewed,
  slotLiveKey,
  summary,
  draftHeight,
  relayoutDrafts,
  useGenSession,
  type SessionDraft,
  type SessionSlot,
  type SessionState,
} from './genSession';
import { DRAFT_WIDTH } from './drafts';
import { useStore } from '../board/useStore';
import { useHeightsVersion, reportHeight, forgetHeight } from '../cards/heights';
import { cardBox } from '../cards/arrange';
import { anchorBox, anchorPort, cardPort, linkPath, mergedLink, type Box } from '../cards/provenance';
import { elementsBBox } from '../board/geometry';
import { reveal } from '../fx/RevealOverlay';
import { KpChips } from '../cards/KpChips';
import { normalizeKnowledgePoints } from './knowledge';

interface Props {
  env: ViewEnv;
  showAnswers: boolean;
  aiOk: boolean;
}

export function DraftLayer({ env, showAnswers, aiOk }: Props) {
  const s = useGenSession();
  const { drawer } = useUi();
  const vp = useStore((st) => st.board.viewport);
  const hv = useHeightsVersion();
  useSyncExternalStore(live.subscribe, live.getVersion);
  // 草稿实测高度出来后按真实高度重新堆叠（不重叠）
  useEffect(() => {
    relayoutDrafts();
  }, [hv, s?.drafts.length, s?.slots.length]);
  // 点云显现：新的草稿落地、换一道完成时，按卡片真实版面先由细点聚成形状，再交叉淡入真卡片
  const seen = useRef<{ keys: Set<string>; busy: Set<string>; init: boolean }>({ keys: new Set(), busy: new Set(), init: false });
  useEffect(() => {
    if (!s) {
      seen.current = { keys: new Set(), busy: new Set(), init: false };
      return;
    }
    const prev = seen.current;
    const keys = new Set(s.drafts.map((d) => d.key));
    const busy = new Set(s.drafts.filter((d) => d.busy).map((d) => d.key));
    for (const d of s.drafts) {
      const landed = prev.init && !prev.keys.has(d.key);
      const swapped = prev.busy.has(d.key) && !d.busy;
      if (landed || swapped) reveal.card(document.querySelector<HTMLElement>(`[data-draft-key="${d.key}"]`), d.x, d.y);
    }
    seen.current = { keys, busy, init: true };
  }, [s]);
  const top = drawer[drawer.length - 1];
  if (!s || (!s.drafts.length && !s.slots.length)) return null;
  const focusKey = top?.kind === 'draft' ? top.key : null;
  const k = 1 / Math.max(0.05, vp.zoom);
  // 出处：板书选区的锚框 / 父题题卡 / 综合题的多张来源（汇合线）/ 「知识点 / 题库」框（生成中亦可拖动）
  const draftFrameId = `draft-kpf:${s.id}`;
  const rawFrame = s.origin.kind === 'compose' || s.origin.kind === 'bank' ? s.origin.frame : undefined;
  const frameOff = live.cards.get(draftFrameId);
  const liveFrame: Box | undefined = rawFrame ? (frameOff ? { ...rawFrame, x: rawFrame.x + frameOff.dx, y: rawFrame.y + frameOff.dy } : rawFrame) : undefined;
  const sources: Box[] = (() => {
    const o = s.origin;
    if (o.kind === 'board') return [anchorBox(o.bbox)];
    if (o.kind === 'branch') {
      const p = store.getCard(o.cardId);
      return p ? [cardBox(p)] : [];
    }
    if (liveFrame) return [liveFrame];
    if (o.kind === 'bank') return [];
    const out: Box[] = [];
    for (const id of o.cardIds) {
      const c = store.getCard(id);
      if (c) out.push(cardBox(c));
    }
    for (const key of o.sourceKeys) {
      const els = store.getElements(key.split('|'));
      if (els.length) out.push(anchorBox(elementsBBox(els)));
    }
    return out;
  })();
  const anchor: Box | null = sources[0] ?? null;
  const draftLiveId = (key: string) => `draft-card:${key}`;
  const slotIdOf = (b: SessionSlot, i: number) => b.id ?? String(i);
  const slotLiveId = (b: SessionSlot, i: number) => slotLiveKey(s.id, slotIdOf(b, i));
  const liveDraftBox = (d: SessionDraft): Box => {
    const o = live.cards.get(draftLiveId(d.key));
    return { x: d.x + (o?.dx ?? 0), y: d.y + (o?.dy ?? 0), w: DRAFT_WIDTH, h: draftHeight(d) };
  };
  const liveSlotBox = (b: SessionSlot, i: number): Box => {
    const o = live.cards.get(slotLiveId(b, i));
    return o ? { ...b, x: b.x + o.dx, y: b.y + o.dy } : b;
  };
  const targets: { key: string; box: Box; pending: boolean }[] = [
    ...s.drafts.map((d) => ({ key: d.key, box: liveDraftBox(d), pending: false })),
    ...s.slots.map((b, i) => ({ key: `slot_${slotIdOf(b, i)}`, box: liveSlotBox(b, i), pending: true })),
  ];
  const links = sources.length
    ? targets.map((t) => {
        if (s.origin.kind === 'branch') {
          const a = sources[0];
          return { ...t, feeders: [] as string[], lp: linkPath({ x: a.x + a.w, y: a.y + 24 }, cardPort(t.box, 'right'), 'right', 9 * k) };
        }
        if (sources.length === 1) {
          const ap = anchorPort(sources[0], t.box);
          return { ...t, feeders: [] as string[], lp: linkPath(ap.p, cardPort(t.box, ap.side), ap.side, 9 * k) };
        }
        const m = mergedLink(sources, t.box, 9 * k)!;
        return { ...t, feeders: m.feeders, lp: m.trunk };
      })
    : [];
  const composeFrame = s.origin.kind === 'compose' ? liveFrame : undefined;
  const frameTitle =
    s.origin.kind === 'compose'
      ? `知识点 · ${s.drafts.length + s.slots.length} 题`
      : s.origin.kind === 'bank'
        ? `题库母题 · ${s.drafts.length + s.slots.length} 题`
        : '';
  const framePoints = s.origin.kind === 'compose' ? s.origin.req.points : s.origin.kind === 'bank' ? s.origin.labels : [];
  // 批次条：放在最后一批（或占位）那一列的下方
  const lastBatch = s.slots.length ? s.slots : s.drafts.filter((d) => d.batchId === s.drafts[s.drafts.length - 1].batchId).map((d) => ({ x: d.x, y: d.y, w: DRAFT_WIDTH, h: draftHeight(d) }));
  const barX = lastBatch.length ? Math.min(...lastBatch.map((b) => b.x)) : (anchor?.x ?? 0);
  const barY = lastBatch.length ? Math.max(...lastBatch.map((b) => b.y + b.h)) + 14 : (anchor ? anchor.y + anchor.h + 14 : 0);
  return (
    <>
      <svg className="prov-layer draft-links" width="1" height="1" aria-hidden="true">
        {anchor && s.origin.kind === 'board' && (
          <rect className="prov-anchor is-hot is-generating" x={anchor.x} y={anchor.y} width={anchor.w} height={anchor.h} rx={12 * k} strokeWidth={1.5 * k} strokeDasharray={`${6 * k} ${4 * k}`} />
        )}
        {s.origin.kind === 'compose' && !composeFrame && sources.length > 1 && sources.map((b, i) => (
          <rect key={`src_${i}`} className="prov-anchor is-hot is-compose-src" x={b.x - 4 * k} y={b.y - 4 * k} width={b.w + 8 * k} height={b.h + 8 * k} rx={14 * k} strokeWidth={1.2 * k} strokeDasharray={`${4 * k} ${4 * k}`} />
        ))}
        {links.map((l) => (
          <g key={l.key} className={`prov-link lvl-1 is-draft ${l.pending ? 'is-pending' : ''}`}>
            {l.feeders.map((d, i) => (
              <path key={i} className="is-feeder" d={d} strokeWidth={(l.pending ? 1.2 : 1.5) * k} />
            ))}
            <path d={l.lp.d} strokeWidth={(l.pending ? 1.5 : 2) * k} />
            {l.pending && (
              <>
                {/* 生成中：一段光沿连线从原题匀速流向落点（按屏幕像素恒定速度，长短线速度一致） */}
                <FlowLight d={l.lp.d} k={k} />
              </>
            )}
            <polygon points={l.lp.arrow} />
          </g>
        ))}
      </svg>
      {liveFrame && (
        <DraftKpFrame
          liveId={draftFrameId}
          box={liveFrame}
          title={frameTitle}
          points={framePoints}
          generating={s.slots.length > 0}
          present={env === 'present'}
        />
      )}
      {s.drafts.map((d, i) => {
        const box = liveDraftBox(d);
        return <DraftCard key={d.key} d={d} x={box.x} y={box.y} liveId={draftLiveId(d.key)} index={i} env={env} showAnswers={showAnswers} aiOk={aiOk} focused={focusKey === d.key} session={s} />;
      })}
      {s.slots.map((b, i) => {
        const box = liveSlotBox(b, i);
        const sid = slotIdOf(b, i);
        return (
          <SlotCard
            key={`slot_${sid}`}
            liveId={slotLiveId(b, i)}
            slotTarget={b.id ?? i}
            index={i}
            no={s.drafts.filter((d) => d.batchId === s.slotBatch).length + i + 1}
            box={box}
            progress={i === 0 ? s.progress : ''}
            showFoot={i === 0}
          />
        );
      })}
      {s.drafts.length > 0 && <BatchBar s={s} env={env} aiOk={aiOk} x={barX} y={barY} />}
    </>
  );
}

function DraftKpFrame({
  liveId,
  box,
  title,
  points,
  generating,
  present,
}: {
  liveId: string;
  box: Box;
  title: string;
  points: readonly string[];
  generating: boolean;
  present: boolean;
}) {
  const drag = useRef<{ pointerId: number; rect: DOMRect; start: { x: number; y: number }; dx: number; dy: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => live.setCard(liveId, null), [liveId]);
  const worldAt = (e: { clientX: number; clientY: number }, rect: DOMRect) =>
    screenToWorld(store.board.viewport, { x: e.clientX - rect.left, y: e.clientY - rect.top });
  const end = (commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    live.setCard(liveId, null);
    if (commit && (Math.abs(d.dx) > 0.5 || Math.abs(d.dy) > 0.5)) moveSessionFrame(d.dx, d.dy);
    live.flushNow();
  };
  return (
    <div
      className={`prov-kp-frame is-hot ${dragging ? 'is-dragging' : ''}`}
      style={{ left: box.x, top: box.y, width: box.w, minHeight: box.h }}
      title="拖动可移动知识点框位置（生成过程中也可随时拖动）"
      onPointerDown={(e) => {
        e.stopPropagation();
        if ((e.target as HTMLElement).closest('button, input, a')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (drag.current) return;
        const layer = e.currentTarget.closest('.card-layer') ?? e.currentTarget.offsetParent ?? e.currentTarget;
        const rect = (layer as HTMLElement).getBoundingClientRect();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointerId: e.pointerId, rect, start: worldAt(e, rect), dx: 0, dy: 0 };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) return;
        const w = worldAt(e, d.rect);
        d.dx = w.x - d.start.x;
        d.dy = w.y - d.start.y;
        live.setCard(liveId, { dx: d.dx, dy: d.dy });
      }}
      onPointerUp={(e) => {
        if (drag.current?.pointerId === e.pointerId) end(true);
      }}
      onPointerCancel={(e) => {
        if (drag.current?.pointerId === e.pointerId) end(false);
      }}
    >
      <div className="prov-kp-title">
        <span>{title}</span>
        {generating && <span className="spinner" style={{ width: 11, height: 11 }} />}
      </div>
      {points.length > 0 && <KpChips points={points} max={8} budget={999} size={present ? 'md' : 'sm'} />}
    </div>
  );
}

function SlotCard({
  liveId,
  slotTarget,
  index,
  no,
  box,
  progress,
  showFoot,
}: {
  liveId: string;
  slotTarget: string | number;
  index: number;
  no: number;
  box: Box;
  progress: string;
  showFoot: boolean;
}) {
  const drag = useRef<{ pointerId: number; rect: DOMRect; start: { x: number; y: number }; dx: number; dy: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => live.setCard(liveId, null), [liveId]);
  const worldAt = (e: { clientX: number; clientY: number }, rect: DOMRect) =>
    screenToWorld(store.board.viewport, { x: e.clientX - rect.left, y: e.clientY - rect.top });
  const end = (commit: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    live.setCard(liveId, null);
    if (commit && (Math.abs(d.dx) > 0.5 || Math.abs(d.dy) > 0.5)) moveSessionSlot(slotTarget, d.dx, d.dy);
    live.flushNow();
  };
  return (
    <div
      className={`qcard draft is-skeleton ${dragging ? 'is-dragging' : ''}`}
      style={{ left: box.x, top: box.y, width: DRAFT_WIDTH, minHeight: box.h, animationDelay: `${index * 70}ms` }}
      aria-busy="true"
      title="生成过程中也可拖动调整位置"
      onPointerDown={(e) => {
        e.stopPropagation();
        if ((e.target as HTMLElement).closest('button, input, a')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (drag.current) return;
        const layer = e.currentTarget.closest('.card-layer') ?? e.currentTarget.offsetParent ?? e.currentTarget;
        const rect = (layer as HTMLElement).getBoundingClientRect();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { pointerId: e.pointerId, rect, start: worldAt(e, rect), dx: 0, dy: 0 };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) return;
        const w = worldAt(e, d.rect);
        d.dx = w.x - d.start.x;
        d.dy = w.y - d.start.y;
        live.setCard(liveId, { dx: d.dx, dy: d.dy });
      }}
      onPointerUp={(e) => {
        if (drag.current?.pointerId === e.pointerId) end(true);
      }}
      onPointerCancel={(e) => {
        if (drag.current?.pointerId === e.pointerId) end(false);
      }}
    >
      <div className="skeleton-head">
        <span className="qh-pill is-draft">生成中</span>
        <span className="muted small">第 {no} 题</span>
      </div>
      <div className="skeleton-line w60" />
      <div className="skeleton-line" />
      <div className="skeleton-line w80" />
      <div className="skeleton-line w40" />
      {showFoot && (
        <div className="skeleton-foot">
          <span className="spinner" /> <span className="muted small">{progress || '正在生成…'}</span>
          <span className="spacer" />
          <button className="btn-ghost btn-sm" onClick={cancelSession}>
            取消
          </button>
        </div>
      )}
    </div>
  );
}

function DraftCard({ d, x, y, liveId, index, env, showAnswers, aiOk, focused, session }: { d: SessionDraft; x: number; y: number; liveId: string; index: number; env: ViewEnv; showAnswers: boolean; aiOk: boolean; focused: boolean; session: SessionState }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; rect: DOMRect; start: { x: number; y: number }; sx: number; sy: number; dx: number; dy: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => () => live.setCard(liveId, null), [liveId]);
  const peek = usePeek();
  const lp = useLongPress((x, y) => openDraftMenu(d.key, x, y));
  const q = d.question;
  const kp = normalizeKnowledgePoints(q.knowledgePoints);
  const mode = answerMode({ env, reviewed: d.reviewed, demo: false, revealed: false, peeking: peek.peeking, deskOpen: open ?? showAnswers });
  const tutorial = !!session.tutorial;
  const ref = useRef<HTMLDivElement>(null);
  const worldAt = (e: { clientX: number; clientY: number }, rect: DOMRect) =>
    screenToWorld(store.board.viewport, { x: e.clientX - rect.left, y: e.clientY - rect.top });
  const endDrag = (commit: boolean) => {
    const st = drag.current;
    if (!st) return;
    drag.current = null;
    setDragging(false);
    live.setCard(liveId, null);
    if (st.moved) {
      suppressClick.current = true;
      window.setTimeout(() => (suppressClick.current = false), 0);
      if (commit) moveSessionDraft(d.key, st.dx, st.dy);
    }
    live.flushNow();
  };
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const id = `draft:${d.key}`;
    const ro = new ResizeObserver(() => reportHeight(id, node.offsetHeight));
    ro.observe(node);
    reportHeight(id, node.offsetHeight);
    return () => {
      ro.disconnect();
      forgetHeight(id);
    };
  }, [d.key]);
  return (
    <div
      ref={ref}
      className={`qcard draft env-${env} ${dragging ? 'is-dragging' : ''} ${d.busy ? 'is-regen' : ''} ${env === 'present' ? 'is-present' : ''} ${d.reviewed ? 'is-reviewed' : ''} ${focused ? 'is-focused' : ''}`}
      data-draft-key={d.key}
      style={{ left: x, top: y, width: DRAFT_WIDTH }}
      onPointerDown={(e) => {
        e.stopPropagation();
        lp.onPointerDown(e);
        if ((e.target as HTMLElement).closest('button, input, label, a')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (drag.current) return;
        const layer = e.currentTarget.closest('.card-layer') ?? e.currentTarget.offsetParent ?? e.currentTarget;
        const rect = (layer as HTMLElement).getBoundingClientRect();
        drag.current = { pointerId: e.pointerId, rect, start: worldAt(e, rect), sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, moved: false };
      }}
      onPointerMove={(e) => {
        lp.onPointerMove(e);
        const st = drag.current;
        if (!st || st.pointerId !== e.pointerId) return;
        if (!st.moved) {
          if (Math.hypot(e.clientX - st.sx, e.clientY - st.sy) < 4) return;
          st.moved = true;
          setDragging(true);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            /* ignore */
          }
        }
        const w = worldAt(e, st.rect);
        st.dx = w.x - st.start.x;
        st.dy = w.y - st.start.y;
        live.setCard(liveId, { dx: st.dx, dy: st.dy });
      }}
      onPointerUp={(e) => {
        lp.onPointerUp();
        if (drag.current?.pointerId === e.pointerId) endDrag(true);
      }}
      onPointerCancel={() => {
        lp.onPointerCancel();
        endDrag(false);
      }}
      onContextMenu={lp.onContextMenu}
      onClickCapture={(e) => {
        lp.onClickCapture(e);
        if (suppressClick.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      tabIndex={0}
      aria-label={`草稿 ${index + 1}`}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          openDraftMenu(d.key, r.left + 24, r.top + 24);
        }
      }}
    >
      {d.busy && (
        <div className="regen-veil" aria-live="polite">
          <div className="skeleton-line w60" />
          <div className="skeleton-line" />
          <div className="skeleton-line w80" />
          <span className="regen-veil-t">
            <span className="spinner" /> 正在换一道…
          </span>
        </div>
      )}
      <div className="qcard-head">
        <span className="qh-pill is-draft">草稿 {index + 1}</span>
        <span className="qh-type">{q.type}</span>
        <span className="qh-status">
          {figureState(q) === 'missing' && (
            <span className="qh-pill is-warn" title="AI 不会自动配图，也不会沿用原题图。保留后在检查器「图」页签挂图">
              需配图
            </span>
          )}
          {q.checks.length > 0 && (
            <span className="qh-pill is-warn" title={q.checks.map((c) => c.message).join('\n')}>
              ⚠ {q.checks.length}
            </span>
          )}
          <button className="icon-btn qh-icon" title="丢弃这道草稿" aria-label="丢弃" disabled={d.busy} onClick={() => discardOne(d.key)}>
            <Icon name="close" size={14} />
          </button>
        </span>
      </div>
      {kp.length > 0 && <KpChips points={kp} size={env === 'present' ? 'md' : 'sm'} budget={Math.floor((DRAFT_WIDTH - 40) / 13)} />}
      <div
        className={`draft-body ${env !== 'present' ? 'is-clickable' : ''}`}
        title={env !== 'present' ? '点击打开检查器：逐题审核、编辑' : undefined}
        onClick={() => env !== 'present' && ui.open({ kind: 'draft', key: d.key })}
      >
        <MathText className="q-stem" text={q.stem} />
        <QuestionFigureView q={q} maxH={160} />
        {q.options.length > 0 && (
          <ol className="q-options">
            {q.options.map((o) => (
              <li key={o.label}>
                <span className="q-opt-label">{o.label}.</span>
                <MathText as="span" text={o.text} />
              </li>
            ))}
          </ol>
        )}
      </div>
      {mode === 'folded' && (
        <button className="answer-fold" onClick={() => setOpen(true)}>
          答案与解析 ▸
        </button>
      )}
      {mode === 'shown' && (
        <div className={`card-answer ${peek.peeking ? 'is-peek' : ''}`}>
          {peek.peeking && <div className="peek-flag">仅老师查看 · 松手隐藏</div>}
          <div>
            <span className="q-k">答案</span>
            <MathText as="span" text={q.answer} />
          </div>
          <div>
            <span className="q-k">解析</span>
            <MathText text={q.explanation} />
          </div>
          {env === 'desk' && (
            <button className="link-btn" onClick={() => setOpen(false)}>
              收起
            </button>
          )}
        </div>
      )}
      {d.error && <div className="notice error small">{d.error}</div>}
      <div className="qcard-foot" data-tour={index === 0 ? 'ai-review' : undefined}>
        <label className="review-check">
          <input type="checkbox" checked={d.reviewed} onChange={(e) => setDraftReviewed(d.key, e.target.checked)} />
          {env === 'desk' ? '我已核对答案' : '已核对'}
        </label>
        {env !== 'desk' && (
          <button className={`peek-btn ${peek.holding ? 'is-holding' : ''}`} title="按住查看答案（松手即隐藏）" {...peek.handlers}>
            <Icon name="eye" size={15} /> 按住查看
          </button>
        )}
        <span className="spacer" />
        <button className="btn-ghost btn-sm" disabled={d.busy || tutorial || !aiOk} title={tutorial ? '演示中不支持换一道' : '换一道：按同样的条件重出这一题'} onClick={() => void regenerateDraft(d.key)}>
          {d.busy ? <span className="spinner" /> : <Icon name="refresh" size={14} />} 换一道
        </button>
        <button className="btn-plain btn-sm" disabled={d.busy} onClick={() => void keepDrafts([d.key])}>
          <Icon name="check" size={14} /> 保留
        </button>
      </div>
    </div>
  );
}

function BatchBar({ s, env, aiOk, x, y }: { s: SessionState; env: ViewEnv; aiOk: boolean; x: number; y: number }) {
  const sum = summary(s);
  const generating = s.stage === 'generating';
  const branch = s.origin.kind === 'branch';
  const compose = s.origin.kind === 'compose' ? s.origin : null;
  const count = s.params.count;
  const discardAll = async () => {
    if (sum.reviewed) {
      const v = await askChoice({
        title: `丢弃这一批 ${sum.total} 道草稿？`,
        message: `其中 ${sum.reviewed} 道你已经核对过。丢弃后不可恢复（白板题卡不受影响）。`,
        options: [{ value: 'yes', label: '全部丢弃', kind: 'danger' }],
      });
      if (v !== 'yes') return;
    }
    cancelSession();
    closeSession();
  };
  return (
    <div className={`batch-bar env-${env}`} style={{ left: x, top: y, width: DRAFT_WIDTH }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="batch-sum">
        {branch ? '子题草稿' : compose ? (compose.req.kind === 'synthesis' ? '综合题草稿' : '按知识点出题') : '这一批'} {sum.total} 道
        {sum.total > 0 && (
          <span className="muted">
            {' '}
            · 已核对 {sum.reviewed}
            {sum.warnings ? ` · ⚠ ${sum.warnings}` : ''}
            {sum.needFigure ? ` · ${sum.needFigure} 道需配图` : ''}
          </span>
        )}
      </div>
      <div className="batch-actions">
        <button className="btn-primary btn-sm" data-tour="ai-place" disabled={!sum.total} onClick={() => void keepDrafts()} title="全部转成题卡：未核对的带「待审核」角标，投屏时不可揭示答案">
          <Icon name="check" size={14} /> 全部保留
        </button>
        {env !== 'present' && (
          <button className="btn-plain btn-sm" disabled={!sum.total} onClick={() => s.drafts[0] && ui.open({ kind: 'draft', key: s.drafts[0].key })}>
            逐题审核
          </button>
        )}
        <button className="btn-ghost btn-sm" onClick={() => void discardAll()}>
          全部丢弃
        </button>
        {!generating && !s.tutorial && (
          <button className="btn-ghost btn-sm" disabled={!aiOk} onClick={() => void generateNow()}>
            再出 {count} 道
          </button>
        )}
      </div>
      {s.error && s.failedAt === 'generating' && (
        <div className="notice error small">
          {s.error.message}
          <button className="link-btn" disabled={!aiOk} onClick={() => void generateNow(Math.max(1, count - sum.total))}>
            继续生成
          </button>
        </div>
      )}
    </div>
  );
}

// 连线光流：线性匀速，速度按屏幕像素计（与缩放无关），长线走得久、短线走得快完，速度始终一致。
// 用 Web Animations API 按真实路径长度设定 dashoffset 动画；减少动态效果时不动。
const FLOW_SPEED = 90; // 屏幕 px / 秒
const FLOW_SPEED_CLASSROOM = 70;
function FlowLight({ d, k }: { d: string; k: number }) {
  const head = useRef<SVGPathElement>(null);
  const trail = useRef<SVGPathElement>(null);
  useEffect(() => {
    const h = head.current, t = trail.current;
    if (!h || !t) return;
    const L = h.getTotalLength();
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const seg = 10 * k, trailSeg = 46 * k;
    if (!(L > 0) || reduce) {
      for (const el of [h, t]) { el.style.strokeDasharray = 'none'; }
      return;
    }
    const slow = !!document.querySelector('.app.is-present');
    const duration = Math.max(900, (L / k / (slow ? FLOW_SPEED_CLASSROOM : FLOW_SPEED)) * 1000);
    // 每段只露出一截：间隔大于整条线长，循环时从起点重新出发。
    // 光头与余光前沿对齐、同一时长同一位移，始终同步；前沿从起点匀速走到终点之后再循环。
    const travel = L + trailSeg;
    const dur = duration * travel / L;
    const run = (el: SVGPathElement, len: number) => {
      el.style.strokeDasharray = `${len} ${L + trailSeg * 2}`;
      // 前沿位置 = len - offset：从 0（起点）匀速走到 L + trailSeg（余光完全离开终点）
      return el.animate([{ strokeDashoffset: `${len}` }, { strokeDashoffset: `${len - travel}` }], { duration: dur, iterations: Infinity, easing: 'linear' });
    };
    const a1 = run(h, seg);
    const a2 = run(t, trailSeg);
    return () => { a1.cancel(); a2.cancel(); };
  }, [d, k]);
  return (
    <>
      <path ref={trail} className="flow-light is-trail" d={d} strokeWidth={2.4 * k} />
      <path ref={head} className="flow-light" d={d} strokeWidth={2.4 * k} />
    </>
  );
}
