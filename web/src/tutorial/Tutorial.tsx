// 直接跟随演示白板上的操作，无需逐页点击「下一步」。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useGenSession } from '../ai/genSession';
import { store } from '../board/store';
import { useStore } from '../board/useStore';
import { worldToScreen } from '../board/camera';
import type { Tool } from '../board/types';
import { EXAMPLE_IDS, TUTORIAL_BANNER, WRITE_AT, writingIds, sampleFour, exampleSelected } from './script';
import { LESSONS, nextLesson, TourPractice, type PracticeProps } from './TourPractice';

function rectsIntersect(a: { left: number; top: number; right: number; bottom: number }, b: DOMRect, pad = 6) {
  return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
}

/** 选择不遮挡目标的气泡位置；窄屏停靠在上/下边缘。 */
function placeBubble(t: DOMRect | null, bw: number, bh: number) {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const m = 12;
  const clampX = (x: number) => Math.min(Math.max(m, x), W - bw - m);
  const clampY = (y: number) => Math.min(Math.max(m, y), H - bh - m);
  const dockBottom = { left: (W - bw) / 2, top: H - bh - m };
  const dockTop = { left: (W - bw) / 2, top: m + 56 };
  if (!t) return { left: dockBottom.left, top: H - bh - 48 };
  const below = { left: clampX(t.left + t.width / 2 - bw / 2), top: t.bottom + m };
  const above = { left: clampX(t.left + t.width / 2 - bw / 2), top: t.top - m - bh };
  const left = { left: t.left - m - bw, top: clampY(t.top + t.height / 2 - bh / 2) };
  const right = { left: t.right + m, top: clampY(t.top + t.height / 2 - bh / 2) };
  const narrow = W < 720;
  const inPanel = t.left > W - 470;
  const order = narrow ? [dockBottom, dockTop, below, above] : inPanel ? [left, below, above, dockBottom, dockTop] : [below, above, right, left, dockBottom, dockTop];
  for (const p of order) {
    const r = { left: p.left, top: p.top, right: p.left + bw, bottom: p.top + bh };
    if (r.left < 0 || r.top < 0 || r.right > W || r.bottom > H) continue;
    if (!rectsIntersect(r, t)) return p;
  }
  return t.top + t.height / 2 > H / 2 ? { left: dockTop.left, top: m } : dockBottom;
}

interface Props extends PracticeProps {
  tool: Tool;
  onTool: (tool: Tool) => void;
  onExit: (keep: boolean) => void;
  onRestart: () => void;
}

export function Tutorial({ tool, onTool, practice, setPractice, onExit, onRestart }: Props) {
  const [asking, setAsking] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 12, top: 12 });
  const bubbleRef = useRef<HTMLDivElement>(null);
  const session = useGenSession();
  useStore((s) => s.version);
  const cards = store.board.cards.filter((card) => card.tutorial);
  const drafts = session?.drafts ?? [];
  const checked = drafts.some((draft) => draft.reviewed);
  const loading = session?.stage === 'recognizing' || session?.stage === 'generating';
  const writing = writingIds(store.board);
  const selected = exampleSelected(writing, store.selection);
  const point = worldToScreen(store.board.viewport, WRITE_AT);
  const next = nextLesson(practice);
  const lesson = cards.length ? practice.panel ?? next : null;
  const last = !next;
  const confirming = session?.stage === 'confirming';
  const drawing = !writing.length || tool === 'pen';
  const step = lesson ? LESSONS[lesson].step : drafts.length ? 4 : loading || confirming ? 3 : selected || !drawing ? 2 : 1;
  const targetSel = asking || last || loading ? undefined
    : lesson ? `[data-tour="${next}"]`
    : confirming ? '[data-tour="ai-continue"]'
    : step === 2 && selected ? '[data-tour="sel-ai"]'
    : step === 4 ? (checked ? '[data-tour="ai-place"]' : '[data-tour="ai-review"]') : undefined;

  const hint = session?.stage === 'recognizing' ? '正在载入手写识别示例…'
    : loading ? '正在载入两道示例题…'
    : lesson ? LESSONS[lesson].hint
    : step === 1 ? (writing.length ? '写完后，切换到套索，把题干和图形一起圈起来。' : '用鼠标、手指或笔，在蓝色虚线框里写一个 4，标出 BC 的长度。')
    : step === 2 ? (selected ? '点选区下方的「出 2 道」，先看识别结果。' : store.selection.size ? '还没圈全，请把两行题干、三角形和边长都圈进去。' : '用套索从空白处起笔，围着题干和三角形画一圈。')
    : step === 3 ? '核对示例识别结果，确认 AC = 3、BC = 4，点「继续出 2 道」。'
    : checked ? '点「全部保留」，把草稿放到白板上。' : '展开第一题的答案与解析，确认无误后勾选「我已核对答案」。';

  function selectExample() {
    onTool('lasso');
    store.setSelection([...EXAMPLE_IDS, ...writing]);
  }

  // 跟踪目标位置
  const measure = useCallback(() => {
    const el = targetSel ? (document.querySelector(targetSel) as HTMLElement | null) : null;
    const r = el ? el.getBoundingClientRect() : null;
    const visible = r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight ? r : null;
    setRect((old) =>
      old && visible && old.left === visible.left && old.top === visible.top && old.width === visible.width && old.height === visible.height ? old : visible,
    );
    const b = bubbleRef.current;
    if (b && !lesson && !last) {
      const p = placeBubble(visible, b.offsetWidth, b.offsetHeight);
      setPos((o) => (Math.abs(o.left - p.left) < 1 && Math.abs(o.top - p.top) < 1 ? o : p));
    }
  }, [targetSel, lesson, last]);
  useLayoutEffect(() => {
    measure();
    const t = setInterval(measure, 250);
    window.addEventListener('resize', measure);
    return () => {
      clearInterval(t);
      window.removeEventListener('resize', measure);
    };
  }, [measure, step, asking]);
  // 目标在侧栏滚动区外时滚入视野
  useEffect(() => {
    if (!targetSel) return;
    const t = setTimeout(() => (document.querySelector(targetSel) as HTMLElement | null)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 120);
    return () => clearTimeout(t);
  }, [targetSel, step]);

  // 输入框保留自己的 Esc 行为。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if ((e.target as HTMLElement).closest?.('input, textarea, select')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setAsking((v) => !v);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <>
      {step === 1 && !asking && <div className="tour-write" aria-hidden="true" style={{ left: point.x, top: point.y }}>{!writing.length && '4'}</div>}
      {rect && <div className="tour-ring" style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }} />}
      <div ref={bubbleRef} className="tour-bubble" role="dialog" aria-label="演示教程" style={lesson || last || (step <= 3 && !asking && window.innerWidth >= 720)
        ? { right: 14, top: 74 }
        : step <= 2 && !selected && !asking ? { left: '50%', bottom: 12, transform: 'translateX(-50%)' } : pos}>
        <div className="tour-head">
          <span className="tour-count">
            演示教程 · {last ? '已完成' : `${step}/${LESSONS.knowledge.step}`}
          </span>
          <span className="spacer" />
          <button className="link-btn" onClick={onRestart} title="载入新的演示白板，从第一步重来">
            重播
          </button>
          <button className="link-btn" onClick={() => setAsking(true)}>
            退出
          </button>
        </div>
        <div className="tour-flag">{TUTORIAL_BANNER}</div>
        {asking || last ? (
          <div className="tour-body">
            <h4>{last && !asking ? '试试自己的题目' : '退出教程？'}</h4>
            {last && !asking && <p>换电脑前，记得到「设置 → 数据备份与迁移」导出全部数据，再到新电脑上导入。</p>}
            {last && !asking ? <p>演示卷共 {practice.paper.length} 题，已定位 {practice.located} 张关联题卡。返回后会清空演示卷，原试卷和题库保持不变。</p> : <p>你的白板会原样恢复（包括撤销记录）。演示内容默认不保留。</p>}
            <div className="tour-actions vertical">
              <button className="btn-primary btn-sm" onClick={() => onExit(false)}>
                返回我的白板（不保留演示）
              </button>
              <button className="btn-plain btn-sm" onClick={() => onExit(true)}>
                把演示板存入板书列表，再返回
              </button>
              {asking && (
                <button className="btn-ghost btn-sm" onClick={() => setAsking(false)}>继续教程</button>
              )}
            </div>
          </div>
        ) : (
          <div className="tour-body" aria-live="polite">
            <h4>{lesson ? LESSONS[lesson].title : step === 1 ? '手写补全例题' : step === 2 ? '圈选板书出题' : step === 3 ? '核对手写识别结果' : '核对并保留题卡'}</h4>
            {lesson && practice.panel ? (
              <TourPractice practice={practice} setPractice={setPractice} cards={cards} />
            ) : <p>{hint}</p>}
            {step === 1 && (
              <div className="tour-actions">
                {tool !== 'pen' && <button className="btn-plain btn-sm" onClick={() => onTool('pen')}>切换画笔</button>}
                {writing.length ? (
                  <button className="btn-primary btn-sm" onClick={() => onTool('lasso')}>写好了，用套索</button>
                ) : (
                  <button className="btn-plain btn-sm" onClick={() => { store.commitAdd([sampleFour()]); onTool('lasso'); }}>用示例填入 4</button>
                )}
              </div>
            )}
            {step === 2 && !selected && (
              <div className="tour-actions">
                {tool !== 'lasso' && <button className="btn-primary btn-sm" onClick={() => onTool('lasso')}>切换套索</button>}
                <button className="btn-plain btn-sm" onClick={selectExample}>帮我圈选</button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/** 首次打开空白板时的轻量提示（不遮挡画布，可跳过）。 */
export function TourPrompt({ onStart, onSkip }: { onStart: () => void; onSkip: () => void }) {
  return (
    <div className="tour-prompt" role="note">
      <span>体验手写识别出题、组卷、题库和知识点。无需配置 AI，不改动你的板书和试卷。</span>
      <button className="btn-primary btn-sm" onClick={onStart}>
        开始教程
      </button>
      <button className="btn-ghost btn-sm" onClick={onSkip}>
        跳过
      </button>
    </div>
  );
}
