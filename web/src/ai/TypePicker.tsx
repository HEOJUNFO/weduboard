// 题型与数量联动选择器（先选择题型，再为已选题型配置数量）：
// - 上方多选条按学科列出可选题型（至少保留 1 种，且最多不超过 maxCount 种）；
// - 选中 1 种题型时，下方直接选择该题型数量；
// - 选中 2 种及以上题型时，下方为每个已选题型独立提供 −/+ 步进器并实时汇总总题数，杜绝「总题数少于已选题型数」的矛盾。
import type { GenParams, QuestionType } from './types';
import { SUBJECTS, subjectOf } from '../subjects/subjects';
import { ALL_TYPES, paramsTypeMix, setTypeCountInMix, toggleTypeInMix } from './typeMix';
import { Icon } from '../ui/icons';
import { SegGroup } from '../ui/Segmented';

export function TypePicker({
  params,
  onParams,
  disabled,
  compact,
  maxCount = 5,
}: {
  params: GenParams;
  onParams: (p: GenParams) => void;
  disabled?: boolean;
  compact?: boolean;
  maxCount?: number;
}) {
  const cap = Math.max(1, Math.floor(maxCount) || 5);
  const allowed = SUBJECTS[subjectOf(params.subject)].types;
  const mix = paramsTypeMix(params, cap);
  const sel = ALL_TYPES.filter((t) => (mix[t] ?? 0) > 0) as QuestionType[];
  const total = sel.reduce((sum, t) => sum + (mix[t] ?? 0), 0);
  const allShown = [...allowed, ...sel.filter((t) => !allowed.includes(t))];

  return (
    <div className={`type-picker ${compact ? 'is-compact' : ''}`}>
      <SegGroup as="div" multi role="group" aria-label="题型（可多选）">
        {allShown.map((t) => {
          const on = (mix[t] ?? 0) > 0;
          const last = on && sel.length === 1;
          const atTypeLimit = !on && sel.length >= cap;
          return (
            <button
              key={t}
              type="button"
              aria-pressed={on}
              className={on ? 'is-on' : ''}
              disabled={disabled || atTypeLimit}
              title={
                last
                  ? '至少保留一种题型'
                  : atTypeLimit
                    ? `已达单批上限 ${cap} 题，取消其他题型后可选`
                    : on
                      ? `取消「${t}」`
                      : `加上「${t}」`
              }
              onClick={() => !last && !atTypeLimit && onParams(toggleTypeInMix(params, t, cap))}
            >
              {on && (
                <span className="seg-check" aria-hidden="true">
                  ✓
                </span>
              )}
              {t}
            </button>
          );
        })}
      </SegGroup>

      <div className="type-qty-box" aria-live="polite">
        {sel.length === 1 ? (
          <div className="type-qty-single">
            <span className="type-qty-label">{sel[0]}数量</span>
            {cap <= 5 ? (
              <SegGroup as="div" className="seg-sm" role="radiogroup" aria-label={`${sel[0]}数量`}>
                {Array.from({ length: cap }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={total === n}
                    className={total === n ? 'is-on' : ''}
                    disabled={disabled}
                    onClick={() => onParams(setTypeCountInMix(params, sel[0], n, cap))}
                  >
                    {n}
                  </button>
                ))}
              </SegGroup>
            ) : (
              <div className="type-alloc-step is-md">
                <button
                  type="button"
                  aria-label={`减少${sel[0]}数量`}
                  disabled={disabled || total <= 1}
                  onClick={() => onParams(setTypeCountInMix(params, sel[0], total - 1, cap))}
                >
                  <Icon name="minus" size={13} />
                </button>
                <b>{total}</b>
                <button
                  type="button"
                  aria-label={`增加${sel[0]}数量`}
                  disabled={disabled || total >= cap}
                  onClick={() => onParams(setTypeCountInMix(params, sel[0], total + 1, cap))}
                >
                  <Icon name="plus" size={13} />
                </button>
              </div>
            )}
            <span className="type-qty-total">
              共 <b>{total}</b> 题{cap > 5 ? ` / 上限 ${cap}` : ''}
            </span>
          </div>
        ) : (
          <div className="type-qty-multi">
            <div className="type-qty-head">
              <span className="type-qty-label">各题型数量</span>
              <span className={`type-qty-total ${total >= cap ? 'is-cap' : ''}`}>
                共 <b>{total}</b> / {cap} 题
              </span>
            </div>
            <div className="type-alloc-grid" role="group" aria-label="各题型数量">
              {sel.map((t) => {
                const cnt = mix[t] ?? 1;
                return (
                  <div key={t} className="type-alloc-chip">
                    <span className="type-alloc-name">{t}</span>
                    <div className="type-alloc-step">
                      <button
                        type="button"
                        aria-label={`减少${t}数量`}
                        title={cnt <= 1 ? `最少 1 道；如需移除请在上方取消「${t}」` : `减少 1 道${t}`}
                        disabled={disabled || cnt <= 1}
                        onClick={() => onParams(setTypeCountInMix(params, t, cnt - 1, cap))}
                      >
                        <Icon name="minus" size={12} />
                      </button>
                      <b>{cnt}</b>
                      <button
                        type="button"
                        aria-label={`增加${t}数量`}
                        title={total >= cap ? `已达单批上限 ${cap} 题` : `增加 1 道${t}`}
                        disabled={disabled || total >= cap}
                        onClick={() => onParams(setTypeCountInMix(params, t, cnt + 1, cap))}
                      >
                        <Icon name="plus" size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
