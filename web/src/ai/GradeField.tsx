// 学段：用共享的自绘下拉（与旁边的分段控件同高、同圆角、同聚焦环），不再用原生 select / datalist。
// 识别回填的学段可能不在常用列表里（如「初二」「小学」）：作为一项临时加入列表；需要别的写法时选「其他…」自己填。
import { useEffect, useRef, useState } from 'react';
import { Select } from '../ui/controls';

export const GRADES = ['一年级', '二年级', '三年级', '四年级', '五年级', '六年级', '七年级', '八年级', '九年级', '高一', '高二', '高三'] as const;
const CUSTOM = '__custom__';

export function GradeField({ value, onChange, seg, disabled }: { value: string; onChange: (v: string) => void; seg?: boolean; disabled?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);
  const known = (GRADES as readonly string[]).includes(value);
  const options = [
    ...(value && !known ? [{ value, label: value, hint: '识别回填' }] : []),
    ...GRADES.map((g) => ({ value: g, label: g })),
    { value: CUSTOM, label: '其他（自己填写）…' },
  ];
  if (editing)
    return (
      <input
        ref={ref}
        className={`ui-input grade-input ${seg ? 'is-seg' : ''}`}
        value={text}
        maxLength={20}
        aria-label="学段"
        placeholder="例如：初二"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text.trim()) onChange(text.trim());
          setEditing(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            e.stopPropagation();
            setText(value);
            setEditing(false);
          }
        }}
      />
    );
  return (
    <Select
      value={value || '八年级'}
      options={options}
      ariaLabel="学段"
      size={seg ? 'sm' : 'md'}
      className={`grade-select ${seg ? 'is-seg' : ''}`}
      disabled={disabled}
      minMenuWidth={160}
      onChange={(v) => (v === CUSTOM ? setEditing(true) : onChange(v))}
    />
  );
}
