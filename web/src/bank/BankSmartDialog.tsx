// AI 智能抽题 / 补题：从题库按条件挑原题，缺口由 AI 参照母题补齐；或全部由 AI 改编。
import { useEffect, useState } from 'react';
import { prefs } from '../ai/genSession';
import { cleanKnowledgePoint, normalizeKnowledgePoints } from '../ai/knowledge';
import { TypePicker } from '../ai/TypePicker';
import { paramsTypeMix, selectedTypes, withTypeMix } from '../ai/typeMix';
import { DIFFICULTIES, type GenParams } from '../ai/types';
import { useKnowledgeSuggest } from '../ai/useKnowledgeSuggest';
import { GradeField } from '../ai/GradeField';
import { SubjectField } from '../subjects/SubjectField';
import { subjectOf } from '../subjects/subjects';
import { ComboInput, Switch } from '../ui/controls';
import { Icon } from '../ui/icons';
import { SegGroup } from '../ui/Segmented';
import { smartPickAndFill } from './bankOps';
import type { BankOrigin } from './types';

type Notify = (m: string, k?: 'info' | 'error') => void;
type Strategy = 'prefer_bank' | 'adapt_all';

interface Props {
  defaultTarget?: 'board' | 'paper';
  aiReady: { ok: boolean; reason?: string };
  onDone: () => void;
  onClose: () => void;
  notify: Notify;
}

const STRATEGIES: { id: Strategy; title: string; desc: string; icon: string }[] = [
  { id: 'prefer_bank', title: '原题优先 + AI 补缺', desc: '先用题库里的原题（答案已核对），不够的题型再让 AI 参照母题生成', icon: 'bank' },
  { id: 'adapt_all', title: '全部 AI 改编', desc: '以题库母题为蓝本，每道都换数据或情境，避免学生背过原题', icon: 'spark' },
];

export function BankSmartDialog({ defaultTarget = 'board', aiReady, onDone, onClose, notify }: Props) {
  const [params, setParams] = useState<GenParams>(() => ({ ...prefs.params(), count: 3 }));
  const [points, setPoints] = useState<string[]>([]);
  const [kpInput, setKpInput] = useState('');
  const [origin, setOrigin] = useState<BankOrigin | ''>('');
  const [strategy, setStrategy] = useState<Strategy>('prefer_bank');
  const [target, setTarget] = useState<'board' | 'paper'>(defaultTarget);
  const [reviewedOnly, setReviewedOnly] = useState(true);
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const sugg = useKnowledgeSuggest(kpInput, points, { subject: params.subject, grade: params.grade, limit: 8 });

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !document.querySelector('.ui-menu')) {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [busy, onClose]);

  const addPoint = (v: string) => {
    const c = cleanKnowledgePoint(v);
    if (!c) return;
    setPoints((p) => normalizeKnowledgePoints([...p, c], 6));
    setKpInput('');
  };
  const maxCount = strategy === 'adapt_all' ? 5 : 10;
  const needAi = strategy === 'adapt_all';
  const blocked = needAi && !aiReady.ok;

  const pickStrategy = (next: Strategy) => {
    setStrategy(next);
    const nextCap = next === 'adapt_all' ? 5 : 10;
    setParams((p) => withTypeMix(p, paramsTypeMix(p, nextCap), nextCap));
  };

  const run = async () => {
    if (busy || blocked) return;
    setBusy(true);
    try {
      const normalized = withTypeMix(params, paramsTypeMix(params, maxCount), maxCount);
      await smartPickAndFill(
        {
          origin,
          subject: subjectOf(normalized.subject),
          grade: normalized.grade,
          points,
          types: selectedTypes(normalized),
          typeMix: paramsTypeMix(normalized, maxCount),
          difficulty: normalized.difficulty,
          count: normalized.count,
          reviewedOnly,
          strategy,
          target,
          extra,
        },
        notify,
      );
      onDone();
      onClose();
    } catch (e) {
      notify(`智能抽题失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="choice-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="studio bank-dialog" role="dialog" aria-modal="true" aria-label="AI 智能抽题与补题">
        <div className="studio-head">
          <span className="studio-head-icon">
            <Icon name="spark" size={17} />
          </span>
          <div className="studio-head-text">
            <h3>AI 智能抽题 / 补题</h3>
            <span className="studio-head-sub">优先复用题库已核对母题，缺口题型自动补齐</span>
          </div>
          <span className="spacer" />
          <button className="icon-btn" aria-label="关闭" disabled={busy} onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="bank-dialog-body">
          <section className="bank-section">
            <div className="bank-section-title">出题方式</div>
            <div className="bank-choice-grid" role="radiogroup" aria-label="出题方式">
              {STRATEGIES.map((s) => (
                <button key={s.id} type="button" role="radio" aria-checked={strategy === s.id} className={`bank-choice ${strategy === s.id ? 'is-on' : ''}`} onClick={() => pickStrategy(s.id)}>
                  <span className="bank-choice-icon">
                    <Icon name={s.icon} size={16} />
                  </span>
                  <span className="bank-choice-text">
                    <b>{s.title}</b>
                    <small>{s.desc}</small>
                  </span>
                  <span className="bank-radio" aria-hidden="true" />
                </button>
              ))}
            </div>
          </section>

          <section className="bank-section">
            <div className="bank-section-title">范围</div>
            <div className="bank-grid-2">
              <div className="bank-field">
                <span>学科</span>
                <SubjectField params={params} onParams={setParams} />
              </div>
              <div className="bank-field">
                <span>学段</span>
                <GradeField value={params.grade} onChange={(grade) => setParams((p) => ({ ...p, grade }))} />
              </div>
            </div>
            <div className="bank-field">
              <span>题库来源</span>
              <SegGroup className="seg-sm" as="div" role="radiogroup" aria-label="题库来源">
                {([
                  ['', '全部'],
                  ['own', '仅我的题'],
                  ['ai', '仅 AI 生成'],
                ] as const).map(([v, l]) => (
                  <button key={v || 'all'} type="button" role="radio" aria-checked={origin === v} className={origin === v ? 'is-on' : ''} onClick={() => setOrigin(v)}>
                    {l}
                  </button>
                ))}
              </SegGroup>
            </div>
            <div className="bank-field">
              <span>
                知识点 <em>可选；不填就按学科和题型匹配</em>
              </span>
              <div className="bank-kp-input">
                {points.map((pt) => (
                  <span key={pt} className="kp-chip kp-edit-chip">
                    <span className="kp-chip-text">{pt}</span>
                    <button type="button" className="kp-chip-x" aria-label={`移除 ${pt}`} onClick={() => setPoints((p) => p.filter((x) => x !== pt))}>
                      <Icon name="close" size={11} />
                    </button>
                  </span>
                ))}
                <ComboInput ariaLabel="添加知识点" value={kpInput} onChange={setKpInput} onSubmit={addPoint} placeholder={points.length ? '继续添加…' : '输入知识点，回车添加'} suggestions={sugg} size="sm" />
              </div>
            </div>
          </section>

          <section className="bank-section">
            <div className="bank-section-title">题目</div>
            <div className="bank-field">
              <span>题型与数量（先选题型，再为各题型配数量）</span>
              <TypePicker params={params} onParams={setParams} maxCount={maxCount} />
            </div>
            <div className="bank-field">
              <span>难度</span>
              <SegGroup as="div" role="radiogroup" aria-label="难度">
                {DIFFICULTIES.map((d) => (
                  <button key={d} type="button" role="radio" aria-checked={params.difficulty === d} className={params.difficulty === d ? 'is-on' : ''} onClick={() => setParams((p) => ({ ...p, difficulty: d }))}>
                    {d}
                  </button>
                ))}
              </SegGroup>
            </div>
            {strategy === 'prefer_bank' && <Switch size="sm" checked={reviewedOnly} onChange={setReviewedOnly} label="只抽答案已核对的原题" />}
            <label className="bank-field">
              <span>
                给 AI 的额外要求 <em>可选</em>
              </span>
              <input className="field" maxLength={200} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="如：结合生活情境，计算量适中" />
            </label>
          </section>

          {!aiReady.ok && (
            <div className="notice warn small">
              AI 暂不可用（{aiReady.reason || '未配置模型'}）。{needAi ? '「全部 AI 改编」需要 AI，请改用「原题优先」。' : '仍可抽取题库原题，但缺口无法由 AI 补齐。'}
            </div>
          )}
        </div>

        <div className="studio-foot">
          <div className="studio-actions bank-foot">
            <span className="bank-foot-label">放到</span>
            <SegGroup className="seg-sm" role="radiogroup" aria-label="放到">
              <button type="button" role="radio" aria-checked={target === 'board'} className={target === 'board' ? 'is-on' : ''} onClick={() => setTarget('board')}>
                当前白板
              </button>
              <button type="button" role="radio" aria-checked={target === 'paper'} className={target === 'paper' ? 'is-on' : ''} onClick={() => setTarget('paper')}>
                当前试卷
              </button>
            </SegGroup>
            <span className="spacer" />
            <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
              取消
            </button>
            <button type="button" className="btn-primary" disabled={busy || blocked} onClick={() => void run()}>
              {busy ? (
                <>
                  <span className="spinner is-light" /> 处理中…
                </>
              ) : (
                <>
                  <Icon name="spark" size={14} /> 出 {params.count} 道题
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
