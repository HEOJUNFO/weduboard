// 组卷用的数值输入（分值、时长）与答题空白选择：工作台与检查器共用，外观来自 controls.css 的 num-field。
// 失焦 / 回车提交并校验；非法输入不写入、恢复原值并提示。
import { useEffect, useState } from 'react';
import { Select } from '../ui/controls';
import type { FigurePosition } from './types';
import { ANSWER_LINE_CHOICES, formatScore, parseScore } from './paperOps';

type Parse = (s: string) => { ok: true; value: number | null } | { ok: false; message: string };

export function NumField({
  value,
  parse = parseScore,
  onCommit,
  notify,
  unit,
  placeholder = '—',
  ariaLabel,
  width,
  format = formatScore,
}: {
  value: number | null;
  parse?: Parse;
  onCommit: (v: number | null) => void;
  notify: (m: string, k?: 'info' | 'error') => void;
  unit?: string;
  placeholder?: string;
  ariaLabel: string;
  width?: number;
  format?: (v: number | null) => string;
}) {
  const shown = format(value);
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(shown);
    setBad(false);
  }, [shown]);
  const commit = () => {
    const r = parse(text);
    if (!r.ok) {
      notify(r.message, 'error');
      setText(shown);
      setBad(false);
      return;
    }
    setBad(false);
    onCommit(r.value);
    setText(format(r.value));
  };
  return (
    <span className={`num-field ${bad ? 'is-bad' : ''}`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <input
        value={text}
        inputMode="decimal"
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={bad || undefined}
        style={width ? { width } : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setBad(!parse(e.target.value).ok);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setText(shown);
            setBad(false);
            e.stopPropagation();
          }
        }}
      />
      {unit && <span className="num-unit">{unit}</span>}
    </span>
  );
}

/** 「每题统一设分」：输入后提交即应用到整节，输入框随即清空。 */
export function BulkScore({ onApply, notify, ariaLabel }: { onApply: (v: number) => void; notify: (m: string, k?: 'info' | 'error') => void; ariaLabel: string }) {
  const [k, setK] = useState(0);
  return <NumField key={k} value={null} placeholder="统一" unit="分/题" ariaLabel={ariaLabel} notify={notify} onCommit={(v) => (v != null && onApply(v), setK((x) => x + 1))} />;
}

const LINE_OPTIONS = ANSWER_LINE_CHOICES.map((n) => ({ value: String(n), label: n ? `${n} 行` : '不留空白' }));

export function AnswerLinesSelect({ value, onChange, size = 'sm' }: { value: number; onChange: (n: number) => void; size?: 'sm' | 'md' }) {
  return <Select value={String(value)} options={LINE_OPTIONS} onChange={(v) => onChange(Number(v))} ariaLabel="学生版答题空白" size={size} />;
}

const POSITION_OPTIONS = [
  { value: 'beside', label: '题干右侧', hint: '左文右图，空间不足时另起一行' },
  { value: 'left', label: '下方靠左' },
  { value: 'center', label: '下方居中' },
  { value: 'right', label: '下方靠右' },
] as const;

export function FigurePositionSelect({ value = 'center', onChange }: { value?: FigurePosition; onChange: (v: FigurePosition) => void }) {
  return <Select<FigurePosition> value={value} options={POSITION_OPTIONS} onChange={onChange} ariaLabel="题图位置" size="sm" minMenuWidth={210} />;
}
