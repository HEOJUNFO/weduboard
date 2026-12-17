// 「继续出题」意图组合器 UI（供白板浮层 BranchPop 与检查器抽屉复用）：
// - 难度调整（单选互斥）：降低一档 / 保持同档 / 提高一档
// - 变式方向（多选叠加 + 互斥可视化 + 一键智能替换）
// - 数量与附带题图开关 + 实时方案预览 + 生成 / 自定义入口
import { useState } from 'react';
import { TypePicker } from '../ai/TypePicker';
import { mixLabel, paramsTypeMix, selectedTypes, withTypeMix, type TypeMixMap } from '../ai/typeMix';
import type { GenParams, QuestionType } from '../ai/types';
import { Icon } from '../ui/icons';
import { SegGroup } from '../ui/Segmented';
import {
  applyShift,
  BRANCH_MODIFIERS,
  BRANCH_SHIFTS,
  DEFAULT_BRANCH_SELECTION,
  describeBranchSelection,
  modifierById,
  modifierConflicts,
  shiftDifficulty,
  shiftOptionOf,
  toggleModifier,
  type BranchDifficultyShift,
  type BranchModifierId,
  type BranchSelection,
} from './branchPresets';

interface Props {
  baseParams: GenParams;
  disabled: boolean;
  customDisabled?: boolean;
  hasImage?: boolean;
  onGenerate: (sel: BranchSelection, count: number, types: QuestionType[], sendFigure: boolean, typeMix: TypeMixMap) => void;
  onCustom: () => void;
}

export function BranchBuilder({
  baseParams,
  disabled,
  customDisabled = false,
  hasImage = false,
  onGenerate,
  onCustom,
}: Props) {
  const [sel, setSel] = useState<BranchSelection>(DEFAULT_BRANCH_SELECTION);
  const [typeParams, setTypeParams] = useState<GenParams>(() =>
    withTypeMix({ ...baseParams, count: 2 }, { [baseParams.type]: 2 }, 5),
  );
  const [sendFigure, setSendFigure] = useState(false);
  const [swapNote, setSwapNote] = useState<string | null>(null);

  const baseDifficulty = baseParams.difficulty;
  const targetDifficulty = shiftDifficulty(baseDifficulty, sel.shift);
  const mix = paramsTypeMix(typeParams, 5);
  const types = selectedTypes(typeParams);
  const count = typeParams.count;
  const typeSummary = types.length === 1 ? `${count} 道${types[0]}` : mixLabel(typeParams);
  const summary = `${typeSummary} · ${describeBranchSelection(sel)}`;
  const isDefaultType = types.length === 1 && types[0] === baseParams.type;

  const handleShift = (shift: BranchDifficultyShift) => {
    const res = applyShift(sel, shift);
    setSel(res.next);
    if (res.removed.length) {
      const names = res.removed.map((id) => `「${modifierById(id).label}」`).join('、');
      setSwapNote(`切换到「${shiftOptionOf(shift).label}」时已自动取消互斥项 ${names}`);
    } else {
      setSwapNote(null);
    }
  };

  const handleToggle = (id: BranchModifierId) => {
    const res = toggleModifier(sel, id);
    setSel(res.next);
    if (res.added && (res.replacedModifiers.length || res.resetShift)) {
      const notes: string[] = [];
      if (res.resetShift) notes.push('难度已切回「保持同档」');
      if (res.replacedModifiers.length) {
        const names = res.replacedModifiers.map((cid) => `「${modifierById(cid).label}」`).join('、');
        notes.push(`已替换互斥项 ${names}`);
      }
      setSwapNote(notes.join('，'));
    } else {
      setSwapNote(null);
    }
  };

  return (
    <div className="branch-builder">
      {/* 1. 题型与数量（先选择题型，再配各题型数量） */}
      <div className="branch-sec">
        <div className="branch-sec-head">
          <span>
            题型与数量 <em>先选题型，再定题数</em>
          </span>
          {isDefaultType ? (
            <span className="muted small">同原题（{baseParams.type}）</span>
          ) : (
            <button
              type="button"
              className="branch-clear-btn"
              onClick={() => setTypeParams(withTypeMix({ ...baseParams, count: 2 }, { [baseParams.type]: 2 }, 5))}
            >
              恢复原题型
            </button>
          )}
        </div>
        <TypePicker params={typeParams} onParams={setTypeParams} maxCount={5} compact />
      </div>

      {/* 2. 难度调整（单选互斥轴） */}
      <div className="branch-sec">
        <div className="branch-sec-head">
          <span>难度调整</span>
          <span className="branch-diff-tag">
            {targetDifficulty !== baseDifficulty
              ? `${baseDifficulty} → ${targetDifficulty}`
              : sel.shift === 1
                ? `保持${baseDifficulty} · 深化推理`
                : sel.shift === -1
                  ? `保持${baseDifficulty} · 精简步骤`
                  : `当前 ${baseDifficulty}`}
          </span>
        </div>
        <SegGroup as="div" className="branch-shift-seg" role="radiogroup" aria-label="难度调整">
          {BRANCH_SHIFTS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={sel.shift === s.shift}
              className={sel.shift === s.shift ? 'is-on' : ''}
              title={s.hint}
              onClick={() => handleShift(s.shift)}
            >
              {s.label}
            </button>
          ))}
        </SegGroup>
      </div>

      {/* 2. 变式方向（多选 + 冲突识别与一键替换） */}
      <div className="branch-sec">
        <div className="branch-sec-head">
          <span>
            变式方向 <em>可多选</em>
          </span>
          {sel.modifiers.length > 0 ? (
            <button
              type="button"
              className="branch-clear-btn"
              onClick={() => {
                setSel((cur) => ({ ...cur, modifiers: [] }));
                setSwapNote(null);
              }}
            >
              清空（{sel.modifiers.length}）
            </button>
          ) : (
            <span className="muted small">不选则默认同类变式</span>
          )}
        </div>
        <div className="branch-mod-grid" role="group" aria-label="变式方向">
          {BRANCH_MODIFIERS.map((m) => {
            const active = sel.modifiers.includes(m.id);
            const conflict = active ? null : modifierConflicts(m.id, sel);
            const isConflict = Boolean(conflict && (conflict.shiftConflict || conflict.modifierIds.length > 0));
            const tooltip = isConflict
              ? `与已选「${conflict!.labels.join('、')}」互斥；点击将自动替换`
              : m.hint;
            return (
              <button
                key={m.id}
                type="button"
                className={`branch-mod ${active ? 'is-on' : ''} ${isConflict ? 'is-conflict' : ''}`}
                aria-pressed={active}
                title={tooltip}
                onClick={() => handleToggle(m.id)}
              >
                <span className="branch-mod-top">
                  <b>{m.label}</b>
                  {active ? (
                    <span className="branch-mod-check" aria-hidden="true">
                      <Icon name="check" size={11} strokeWidth={2.8} />
                    </span>
                  ) : isConflict ? (
                    <span className="branch-mod-mutex">互斥</span>
                  ) : null}
                </span>
                <small>{m.hint}</small>
              </button>
            );
          })}
        </div>
        {swapNote && <div className="branch-swap-note">{swapNote}</div>}
      </div>

      {/* 3. 附带题图（仅源题有图时显示） */}
      {hasImage && (
        <div className="pop-row branch-ctrl-row">
          <label className="menu-check-inline small" title="把本题题图一起发给 AI，仅作参照图形结构">
            <input type="checkbox" checked={sendFigure} onChange={(e) => setSendFigure(e.target.checked)} />
            附带源题题图（仅作参照图形结构）
          </label>
        </div>
      )}

      {/* 4. 方案摘要 + 操作栏 */}
      <div className="branch-summary" title={summary}>
        <span className="branch-summary-label">方案</span>
        <span className="branch-summary-text">{summary}</span>
      </div>

      <div className="branch-foot">
        <button type="button" className="btn-plain btn-sm" disabled={customDisabled} onClick={onCustom}>
          自定义…
        </button>
        <button
          type="button"
          className="btn-primary btn-sm branch-go-btn"
          disabled={disabled}
          onClick={() => onGenerate(sel, count, types, sendFigure, mix)}
        >
          <Icon name="spark" size={14} /> 生成 {count} 道子题
        </button>
      </div>
    </div>
  );
}
