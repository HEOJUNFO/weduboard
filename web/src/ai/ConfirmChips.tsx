// 画布上的识别核对：低置信项的候选 chip 直接贴在对应区域旁；「待确认属性」默认不采用；
// 选区下方一条状态条：还剩几处待确认 · 全部按默认继续（未处理的保持识别原文，属性不采用）· 详细核对。
import { useState } from 'react';
import { useStore } from '../board/useStore';
import { worldToScreen } from '../board/camera';
import { MathText } from '../ui/MathText';
import { Icon } from '../ui/icons';
import { ui } from '../ui/uiStore';
import type { ViewEnv } from '../ui/display';
import { chooseCandidate, closeSession, continueAfterConfirm, editRegion, recognizeNow, sessionConfirmed, setAdopted, type SessionState } from './genSession';
import { MaskDialog } from './QuickBar';
import { SegGroup } from '../ui/Segmented';

export function ConfirmChips({ s, env, aiOk }: { s: SessionState; env: ViewEnv; aiOk: boolean }) {
  const vp = useStore((st) => st.board.viewport);
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [mask, setMask] = useState(false);
  const [piOk, setPiOk] = useState(false);
  if (s.origin.kind !== 'board' || s.stage !== 'confirming' || !s.confirm || s.confirm.manual || !s.recognition) return null;
  const snap = s.origin.snapshot;
  const rec = s.recognition;
  const big = env !== 'desk';
  const lows = s.confirm.regions.filter((r) => r.low || r.choice);
  const open = s.confirm.regions.filter((r) => r.low && !r.choice).length;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const place = (wx: number, wy: number, w = 300) => {
    const p = worldToScreen(vp, { x: wx, y: wy });
    let left = p.x + 12;
    if (left + w > W - 12) left = Math.max(12, W - w - 12);
    return { left, top: Math.min(Math.max(60, p.y), H - 140) };
  };
  // 多个低置信项相邻时向下错开，避免叠在一起
  let lastTop = -1e9;
  const chips = lows.map((r) => {
    const reg = snap.regions.find((x) => x.id === r.id);
    const at = reg ? place(reg.world.maxX, (reg.world.minY + reg.world.maxY) / 2 - 20) : place(s.origin.kind === 'board' ? s.origin.bbox.maxX : 0, 0);
    if (at.top < lastTop + 96) at.top = lastTop + 96;
    lastTop = at.top;
    return { r, at };
  });
  const fig = snap.regions.find((x) => s.confirm!.regions.some((r) => r.id === x.id && (r.kind === 'figure' || r.kind === 'graph')));
  const pendAt = (() => {
    const b = fig?.world ?? s.origin.bbox;
    const at = place(b.maxX, b.minY);
    if (at.top < lastTop + 96 && chips.length) at.top = lastTop + 96;
    return at;
  })();
  const sb = s.origin.bbox;
  const bar = worldToScreen(vp, { x: (sb.minX + sb.maxX) / 2, y: sb.maxY });
  const barLeft = Math.min(Math.max(bar.x, 230), W - 230);
  const barTop = Math.min(bar.y + 16, H - (big ? 96 : 76));
  const blockedPI = rec.personalInfoSuspected && !piOk;

  return (
    <>
      {chips.map(({ r, at }) => (
        <div key={r.id} className={`confirm-chip ${big ? 'is-big' : ''} ${r.choice || !r.low ? 'is-done' : ''}`} style={at} onPointerDown={(e) => e.stopPropagation()} data-tour={r.kind === 'figure' ? 'ai-chip' : undefined}>
          <div className="cc-head">
            <span className="cc-id">{r.id}</span>
            {r.choice || !r.low ? <span className="cc-ok">✓ 已确认{r.choice ? `：${r.choice}` : ''}</span> : <span className="cc-q">⚠ {r.question || '这里识别不确定'}</span>}
          </div>
          {r.reason && r.low && !r.choice && <div className="cc-reason muted small">{r.reason}</div>}
          {editing === r.id ? (
            <div className="cc-edit">
              <textarea className="field" rows={3} value={text} autoFocus onChange={(e) => setText(e.target.value)} />
              <MathText className="cc-preview small" text={text} />
              <div className="actions">
                <button
                  className="btn-primary btn-sm"
                  onClick={() => {
                    editRegion(r.id, text);
                    setEditing(null);
                  }}
                >
                  确定
                </button>
                <button className="btn-ghost btn-sm" onClick={() => setEditing(null)}>
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div className="chips">
              {r.candidates.map((c) => (
                <button key={c} className={`chip ${r.choice === c ? 'is-on' : ''}`} onClick={() => chooseCandidate(r.id, c)}>
                  {c}
                </button>
              ))}
              <button
                className="chip is-ghost"
                onClick={() => {
                  setText(r.content);
                  setEditing(r.id);
                }}
              >
                改字…
              </button>
            </div>
          )}
        </div>
      ))}
      {rec.pendingAssumptions.length > 0 && (
        <div className={`confirm-chip is-assume ${big ? 'is-big' : ''}`} style={pendAt} onPointerDown={(e) => e.stopPropagation()}>
          <div className="cc-head">
            <span className="cc-q">看起来如此，但板书没有标注</span>
          </div>
          {rec.pendingAssumptions.map((p) => {
            const on = s.confirm!.adopted.has(p.id);
            return (
              <div key={p.id} className="cc-assume">
                <MathText as="span" className="cc-stmt" text={p.statement} />
                <SegGroup as="div">
                  <button className={!on ? 'is-on' : ''} onClick={() => setAdopted(p.id, false)} title="默认：不作为题设">
                    不采用
                  </button>
                  <button className={on ? 'is-on' : ''} onClick={() => setAdopted(p.id, true)} title={p.reason}>
                    采用
                  </button>
                </SegGroup>
              </div>
            );
          })}
        </div>
      )}
      <div className={`confirm-bar ${big ? 'is-big' : ''}`} style={{ left: barLeft, top: barTop }} onPointerDown={(e) => e.stopPropagation()} data-tour="ai-confirm">
        {rec.personalInfoSuspected && (
          <div className="notice warn small">
            识别发现疑似学生个人信息{rec.personalInfoNote ? `：${rec.personalInfoNote}` : ''}。
            <button className="link-btn" onClick={() => setMask(true)}>
              返回遮挡
            </button>
            <label className="menu-check-inline small">
              <input type="checkbox" checked={piOk} onChange={(e) => setPiOk(e.target.checked)} />
              我已检查，可以继续
            </label>
          </div>
        )}
        <div className="confirm-bar-row">
          <span className="cb-text">
            {open ? (
              <>
                还有 <b>{open}</b> 处待确认
              </>
            ) : (
              <>
                <span className="tag ok">识别完成</span> <MathText as="span" className="cb-sum" text={rec.summary || ''} />
              </>
            )}
          </span>
          <span className="spacer" />
          <button className="btn-primary btn-sm" data-tour="ai-continue" disabled={!aiOk || blockedPI} title={open ? '未处理的项保持识别原文，待确认属性一律不采用' : undefined} onClick={continueAfterConfirm}>
            {open ? '全部按默认继续' : `继续出 ${s.params.count} 道`} ▸
          </button>
          {!big && !s.tutorial && (
            <button className="btn-ghost btn-sm" onClick={() => ui.open({ kind: 'session' })}>
              详细核对
            </button>
          )}
          {!big && !s.tutorial && s.origin.kind === 'board' && (
            <button
              className="btn-ghost btn-sm"
              title="按识别确认的题干为原题画一张规范的图，放在原题旁边；之后出题会把它作为图形条件"
              onClick={() => {
                if (s.origin.kind !== 'board') return;
                const c = sessionConfirmed();
                ui.openStudio({ mode: 'source', sourceIds: s.origin.elementIds, ...(c ? { confirmed: c } : {}), subject: s.params.subject, grade: s.params.grade });
              }}
            >
              <Icon name="image" size={14} /> 为原题配图
            </button>
          )}
          <button className="icon-btn" title="重新识别" aria-label="重新识别" disabled={!aiOk} onClick={() => void recognizeNow('stop')}>
            <Icon name="refresh" size={15} />
          </button>
          <button className="icon-btn" title="放弃这次出题" aria-label="放弃" onClick={closeSession}>
            <Icon name="close" size={15} />
          </button>
        </div>
      </div>
      {mask && <MaskDialog s={s} onClose={() => setMask(false)} />}
    </>
  );
}
