// 组卷工作台 · 实时纸面：与导出 PDF 同一套分页结果（renderPaperPages）。
// 编辑后去抖重排；题块栅格按内容缓存，只重绘改动过的题；同一时间只有一个排版任务，旧任务作废。
// 纸面上点题目 → 大纲里高亮这道题；点卷头 → 编辑标题、时长、填写栏、说明。
import { useEffect, useRef, useState } from 'react';
import type { ExamPaper } from './types';
import { preparePaperFigures, renderPaperPages, type BlockCache, type PaperKind, type PaperPages } from '../export/paperPdf';
import { renderAnswerSheetPages } from '../export/answerSheetPdf';

export type PaperViewKind = PaperKind | 'sheet';

interface Props {
  paper: ExamPaper;
  kind: PaperViewKind;
  focusItem: string | null;
  onPickItem: (id: string) => void;
  onClearFocus?: () => void;
  onOpenItem: (id: string) => void;
  onPickHeader: (at: { x: number; y: number }) => void;
  /** 右键 / 长按纸面上的题目或卷头 */
  onRegionMenu: (ref: string, x: number, y: number) => void;
  caches: { student: BlockCache; sheet: BlockCache; teacher: BlockCache };
}

const DEBOUNCE = 380;

export function PaperPane({ paper, kind, focusItem, onPickItem, onClearFocus, onOpenItem, onPickHeader, onRegionMenu, caches }: Props) {
  const [result, setResult] = useState<PaperPages | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const gen = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const my = ++gen.current;
    const token = { cancelled: false };
    if (!paper.items.length) {
      setResult(null);
      setBusy(false);
      setError(null);
      return;
    }
    setBusy(true);
    const t = window.setTimeout(() => {
      (async () => {
        const figs = await preparePaperFigures(paper, kind === 'teacher' ? 'teacher' : 'student');
        if (my !== gen.current) return;
        // 实时预览按「仍导出并标注缺图」排版；导出时再让老师选择
        const r =
          kind === 'sheet'
            ? await renderAnswerSheetPages(paper, undefined, figs.urls, { cache: caches.sheet, signal: token })
            : await renderPaperPages(paper, kind, undefined, figs.urls, { cache: caches[kind], signal: token });
        if (my !== gen.current) return;
        setResult(r);
        setError(null);
      })()
        .catch((e) => my === gen.current && !token.cancelled && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => my === gen.current && setBusy(false));
    }, DEBOUNCE);
    return () => {
      token.cancelled = true;
      clearTimeout(t);
    };
  }, [paper, kind, caches]);

  // 选中的题滚入视野
  useEffect(() => {
    if (!focusItem || !scroller.current) return;
    const el = scroller.current.querySelector(`[data-region="${focusItem}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focusItem, result]);

  return (
    <section className="ws-pane paper-pane" aria-label="纸面预览">
      <header className="pane-head">
        <h2>纸面</h2>
        <span className="pane-meta">
          {result ? `${result.size.label.replace(/（.*?）/, '')} · ${result.pages.length} 张${result.size.columns > 1 ? ` · ${result.logicalPages} 栏页` : ''}` : paper.items.length ? '正在排版…' : '空白'}
        </span>
        <span className={`kind-tag is-${kind}`}>{kind === 'teacher' ? '教师版' : kind === 'sheet' ? '答题卡' : '学生版'}</span>
        <span className="spacer" />
        {busy && result && (
          <span className="pane-busy" aria-live="polite">
            <span className="spinner" /> 更新中
          </span>
        )}
        <div className="zoom-group" role="group" aria-label="缩放">
          <button aria-label="缩小" disabled={zoom <= 0.5} onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.1) * 100) / 100))}>
            −
          </button>
          <button className="zoom-n" title="适合宽度" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button aria-label="放大" disabled={zoom >= 2} onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.1) * 100) / 100))}>
            +
          </button>
        </div>
      </header>
      <div
        className="paper-scroll"
        ref={scroller}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('.sheet-region')) onClearFocus?.();
        }}
      >
        {!paper.items.length && (
          <div className="paper-empty">
            <div className="paper-ghost">
              <b>{paper.title || '未命名试卷'}</b>
              <span>从左侧题源拖入题目，或点 ⊕ 加入。</span>
              <span className="muted small">这里会实时显示与导出 PDF 完全一致的纸面。</span>
            </div>
          </div>
        )}
        {error && <div className="notice error small">排版失败：{error}</div>}
        {!result && busy && (
          <div className="progress">
            <span className="spinner" /> 正在排版纸面…
          </div>
        )}
        {result &&
          result.pages.map((src, i) => (
            <div key={i} className="paper-sheet" style={{ width: `${Math.round(zoom * 100)}%`, aspectRatio: `${result.pageW} / ${result.pageH}` }}>
              <img src={src} alt={`第 ${i + 1} 张`} draggable={false} />
              {result.regions[i]?.map((r, k) => (
                <button
                  key={k}
                  data-region={r.ref}
                  className={`sheet-region ${r.ref === 'header' ? 'is-header' : ''} ${focusItem === r.ref ? 'is-focus' : ''}`}
                  style={{ left: `${(r.x / result.pageW) * 100}%`, top: `${(r.y / result.pageH) * 100}%`, width: `${(r.w / result.pageW) * 100}%`, height: `${(r.h / result.pageH) * 100}%` }}
                  title={r.ref === 'header' ? '点击编辑卷头：标题、副标题、时长、填写栏、说明' : '点击在大纲中选中这道题，双击打开检查器'}
                  onClick={(e) => (r.ref === 'header' ? onPickHeader({ x: e.clientX, y: e.clientY }) : onPickItem(r.ref))}
                  onDoubleClick={() => r.ref !== 'header' && onOpenItem(r.ref)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onRegionMenu(r.ref, e.clientX, e.clientY);
                  }}
                />
              ))}
              <span className="sheet-no">{i + 1} / {result.pages.length}</span>
            </div>
          ))}
      </div>
    </section>
  );
}
