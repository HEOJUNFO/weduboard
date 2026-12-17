// 题图 / 解析图尺寸调节条：四档预设（小 / 中 / 标准 / 大）+ 40%–160% 连续滑块 + 一键还原。
import { SegGroup } from '../ui/Segmented';
import { FIGURE_SCALE_MAX, FIGURE_SCALE_MIN, normalizeFigureScale } from './model';

const PRESETS = [
  { label: '小', value: 0.65 },
  { label: '中', value: 0.85 },
  { label: '标准', value: 1 },
  { label: '大', value: 1.3 },
] as const;

export function FigureSizeControl({
  value,
  onChange,
  disabled,
  label = '图片尺寸',
}: {
  value?: number;
  onChange: (scale: number) => void;
  disabled?: boolean;
  label?: string;
}) {
  const cur = normalizeFigureScale(value);
  const pct = Math.round(cur * 100);
  return (
    <div className={`fig-size-ctl ${disabled ? 'is-disabled' : ''}`}>
      <div className="fig-size-top">
        <span className="fig-size-label">{label}</span>
        <SegGroup className="seg-sm" as="div" role="radiogroup" aria-label={label}>
          {PRESETS.map((p) => {
            const on = Math.abs(cur - p.value) < 0.03;
            return (
              <button
                key={p.label}
                type="button"
                role="radio"
                aria-checked={on}
                className={on ? 'is-on' : ''}
                disabled={disabled}
                onClick={() => onChange(p.value)}
              >
                {p.label}
              </button>
            );
          })}
        </SegGroup>
      </div>
      <div className="fig-size-slider-row">
        <input
          type="range"
          className="fig-size-range"
          min={Math.round(FIGURE_SCALE_MIN * 100)}
          max={Math.round(FIGURE_SCALE_MAX * 100)}
          step={5}
          value={pct}
          disabled={disabled}
          aria-label={`${label}百分比`}
          onChange={(e) => onChange(normalizeFigureScale(Number(e.target.value) / 100))}
        />
        <span className="fig-size-pct">{pct}%</span>
        {cur !== 1 && (
          <button type="button" className="link-btn" disabled={disabled} onClick={() => onChange(1)}>
            还原
          </button>
        )}
      </div>
    </div>
  );
}
