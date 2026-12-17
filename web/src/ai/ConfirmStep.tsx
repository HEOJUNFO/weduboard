import { useState } from 'react';
import { REGION_KIND_LABEL, type Recognition, type RegionKind } from './types';
import { MathText } from '../ui/MathText';

export interface RegionDraft {
  id: string;
  kind: RegionKind;
  content: string;
  low: boolean;
  reason: string;
  question: string;
  candidates: string[];
  /** 老师点选的候选项 */
  choice?: string;
}

export interface ConfirmDraft {
  regions: RegionDraft[];
  adopted: Set<string>;
  teacherNote: string;
  manual: boolean;
}

export function draftFromRecognition(r: Recognition): ConfirmDraft {
  return {
    regions: r.regions.map((x) => ({
      id: x.id,
      kind: x.kind,
      content: x.content,
      low: x.confidence === 'low',
      reason: x.reason,
      question: x.question,
      candidates: x.candidates,
    })),
    adopted: new Set(),
    teacherNote: '',
    manual: false,
  };
}

interface Props {
  recognition: Recognition | null;
  draft: ConfirmDraft;
  onDraft: (d: ConfirmDraft) => void;
  expanded: boolean;
  onExpanded: (v: boolean) => void;
  onReRecognize: () => void;
  canReRecognize: boolean;
}

export function ConfirmStep({ recognition, draft, onDraft, expanded, onExpanded, onReRecognize, canReRecognize }: Props) {
  const [preview, setPreview] = useState(false);
  const lowCount = draft.regions.filter((r) => r.low && !r.choice).length;
  const pending = recognition?.pendingAssumptions ?? [];
  const setRegion = (id: string, patch: Partial<RegionDraft>) =>
    onDraft({ ...draft, regions: draft.regions.map((r) => (r.id === id ? { ...r, ...patch } : r)) });

  if (draft.manual) {
    return (
      <section className="panel-sec">
        <h3>手动描述板书</h3>
        <p className="muted">直接写下题目条件，模型将以此为准出题。公式可用 $…$。</p>
        <textarea
          className="field"
          rows={6}
          placeholder="例如：已知一次函数 $y=kx+b$ 的图象经过 $(0,1)$ 和 $(2,5)$……"
          value={draft.regions[0]?.content ?? ''}
          onChange={(e) => onDraft({ ...draft, regions: [{ id: 'r0', kind: 'text', content: e.target.value, low: false, reason: '', question: '', candidates: [] }] })}
        />
      </section>
    );
  }

  if (!recognition) return null;

  if (!expanded) {
    return (
      <section className="panel-sec confirm-summary">
        <div>
          <span className="tag ok">识别完成</span>
          <span className="muted">无不确定项</span>
        </div>
        <MathText className="summary-text" text={recognition.summary || draft.regions.map((r) => r.content).join('；')} />
        <button className="link-btn" onClick={() => onExpanded(true)}>
          展开核对 / 修改
        </button>
      </section>
    );
  }

  return (
    <section className="panel-sec">
      <div className="sec-head">
        <h3>核对识别结果</h3>
        <button className="link-btn" disabled={!canReRecognize} onClick={onReRecognize}>
          重新识别
        </button>
      </div>
      {recognition.personalInfoSuspected && (
        <div className="notice warn">识别时发现疑似学生个人信息{recognition.personalInfoNote ? `：${recognition.personalInfoNote}` : ''}。请确认后再继续，必要时返回遮挡。</div>
      )}
      {lowCount > 0 && <div className="notice warn">有 {lowCount} 处识别不确定（黄色），请改正或点选候选项。</div>}
      <div className="row-between">
        <span className="muted">{recognition.summary}</span>
        <button className="link-btn" onClick={() => setPreview((v) => !v)}>
          {preview ? '编辑文字' : '预览公式'}
        </button>
      </div>
      <div className="regions">
        {draft.regions.map((r) => (
          <div key={r.id} className={`region ${r.low && !r.choice ? 'is-low' : ''}`}>
            <div className="region-head">
              <span className="region-id">{r.id}</span>
              <span className="muted">{REGION_KIND_LABEL[r.kind]}</span>
              <span className={`tag ${r.low ? 'low' : 'ok'}`}>{r.low ? '低置信' : '高置信'}</span>
            </div>
            {r.low && (r.reason || r.question) && (
              <div className="region-q">
                {r.question && <b>{r.question}</b>}
                {r.reason && <span className="muted">原因：{r.reason}</span>}
                {r.candidates.length > 0 && (
                  <div className="chips">
                    {r.candidates.map((c) => (
                      <button key={c} className={`chip ${r.choice === c ? 'is-on' : ''}`} onClick={() => setRegion(r.id, { choice: r.choice === c ? undefined : c })}>
                        {c}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {preview ? (
              <MathText className="region-preview" text={r.content} />
            ) : (
              <textarea className="field" rows={Math.min(6, Math.max(2, Math.ceil(r.content.length / 28)))} value={r.content} onChange={(e) => setRegion(r.id, { content: e.target.value })} />
            )}
          </div>
        ))}
      </div>
      {pending.length > 0 && (
        <div className="pending">
          <h4>待确认属性</h4>
          <p className="muted">以下属性只是手绘图形「看起来如此」，板书上没有明确标注。未勾选的不会作为题设。</p>
          {pending.map((p) => (
            <label key={p.id} className="menu-check">
              <input
                type="checkbox"
                checked={draft.adopted.has(p.id)}
                onChange={(e) => {
                  const s = new Set(draft.adopted);
                  if (e.target.checked) s.add(p.id);
                  else s.delete(p.id);
                  onDraft({ ...draft, adopted: s });
                }}
              />
              <span>
                <MathText as="span" text={p.statement} />
                <small>{p.reason}</small>
              </span>
            </label>
          ))}
        </div>
      )}
      <label className="field-label">
        <span>补充说明（可选）</span>
        <input className="field" maxLength={300} value={draft.teacherNote} placeholder="例如：右侧是草稿，忽略" onChange={(e) => onDraft({ ...draft, teacherNote: e.target.value })} />
      </label>
    </section>
  );
}
