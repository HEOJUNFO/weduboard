// 试卷字号（组卷工作台顶栏）：预设（小 / 标准 / 大 / 特大）+ 0.5px 微调；「分别设置」可单独调标题、大题标题、题干、选项、答案与解析。
// 随试卷保存（paper.typography），纸面预览、分页与 PDF 同步生效。
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../ui/icons';
import {
  FONT_BASE_MAX,
  FONT_BASE_MIN,
  FONT_PART_LABEL,
  FONT_PART_MAX,
  FONT_PART_MIN,
  FONT_PARTS,
  FONT_PRESETS,
  FONT_STEP,
  normalizeTypography,
  presetOf,
  resolveTypography,
  setPart,
  typographyLabel,
  type PaperTypography,
} from './typography';
import { SegGroup } from '../ui/Segmented';

function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string }) {
  return (
    <span className="font-stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`${label}减小`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - FONT_STEP))}>
        −
      </button>
      <span className="font-stepper-v" aria-live="polite">
        {value}
      </span>
      <button type="button" aria-label={`${label}增大`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + FONT_STEP))}>
        ＋
      </button>
    </span>
  );
}

export function PaperFontPicker({ value, onChange, disabled }: { value: PaperTypography | undefined; onChange: (v: PaperTypography) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(() => !!Object.keys(normalizeTypography(value).parts ?? {}).length);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const t = normalizeTypography(value);
  const r = resolveTypography(t);
  const preset = presetOf(t);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const el = e.target as Node;
      if (pop.current?.contains(el) || btn.current?.contains(el)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  const rect = btn.current?.getBoundingClientRect();
  const left = rect ? Math.min(Math.max(12, rect.right - 340), window.innerWidth - 352) : 12;
  const top = rect ? rect.bottom + 6 : 60;
  return (
    <>
      <button ref={btn} type="button" className="ui-select size-sm font-pick-btn" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} title="试卷字号：预览与 PDF 同步" onClick={() => setOpen((v) => !v)}>
        <Icon name="text" size={14} /> {typographyLabel(t)}
      </button>
      {open && (
        <div ref={pop} className="pop font-pop" style={{ left, top, width: 340 }} role="dialog" aria-label="试卷字号">
          <div className="pop-title">
            字号 <span className="muted small">预览、分页与 PDF 同步</span>
          </div>
          <div className="pop-row">
            <SegGroup className="seg-sm" role="radiogroup" aria-label="字号预设">
              {FONT_PRESETS.map((p) => (
                <button key={p.id} role="radio" aria-checked={preset?.id === p.id} className={preset?.id === p.id ? 'is-on' : ''} onClick={() => onChange({ ...t, base: p.base })}>
                  {p.label}
                </button>
              ))}
            </SegGroup>
            <span className="spacer" />
            <span className="muted small">基准</span>
            <Stepper value={t.base} min={FONT_BASE_MIN} max={FONT_BASE_MAX} label="基准字号" onChange={(b) => onChange({ ...t, base: b })} />
          </div>
          <p className="muted small pop-note">
            题干 {r.stem}px · 选项 {r.option}px · 标题 {r.title}px{preset ? '' : '（已微调）'}。标准 = 原来的字号。
          </p>
          <button className="link-btn" aria-expanded={detail} onClick={() => setDetail((v) => !v)}>
            {detail ? '▾' : '▸'} 分别设置标题、题干、选项、答案…
          </button>
          {detail && (
            <div className="font-parts">
              {FONT_PARTS.map((k) => {
                const own = t.parts?.[k];
                const cur = own ?? (k === 'subtitle' ? r.subtitle : r[k]);
                return (
                  <div key={k} className={`font-part ${own !== undefined ? 'is-own' : ''}`}>
                    <span className="font-part-k">{FONT_PART_LABEL[k]}</span>
                    <Stepper value={cur} min={FONT_PART_MIN} max={FONT_PART_MAX} label={FONT_PART_LABEL[k]} onChange={(v) => onChange(setPart(t, k, v))} />
                    {own !== undefined ? (
                      <button className="link-btn small" title="回到跟随基准字号" onClick={() => onChange(setPart(t, k, null))}>
                        跟随基准
                      </button>
                    ) : (
                      <span className="muted small">跟随基准</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
}
