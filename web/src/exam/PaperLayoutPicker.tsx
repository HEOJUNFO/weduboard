// 纸张规格与密封线选择（组卷工作台顶栏）。选择随试卷保存。
import { PAPER_SIZES, paperSize, type PaperLayoutSetting, type PaperSizeId } from '../export/paperFormat';
import { Select, Switch } from '../ui/controls';

interface Props {
  value: PaperLayoutSetting;
  onChange: (v: PaperLayoutSetting) => void;
  compact?: boolean;
  disabled?: boolean;
}

const OPTIONS = PAPER_SIZES.map((s) => ({
  value: s.id,
  label: `${s.label}（${s.w}×${s.h} mm）`,
  short: s.label.replace(/（.*?）/, ''),
  hint: s.hint,
}));

export function PaperLayoutPicker({ value, onChange, compact, disabled }: Props) {
  const size = paperSize(value.size);
  return (
    <div className={`paper-layout-pick ${compact ? 'is-compact' : ''}`}>
      <Select<PaperSizeId>
        value={value.size}
        options={OPTIONS}
        ariaLabel="纸张规格"
        prefix="纸张"
        size={compact ? 'sm' : 'md'}
        disabled={disabled}
        minMenuWidth={320}
        className="paper-select"
        // 换纸张时密封线回到该规格的默认值（考试用的双栏大纸默认带，A4/16开等默认不带）
        onChange={(id) => onChange({ size: id, sealLine: paperSize(id).sealDefault })}
      />
      <Switch
        size="sm"
        checked={value.sealLine}
        disabled={disabled}
        onChange={(v) => onChange({ ...value, sealLine: v })}
        label="密封线"
        title="只用于学生版：左侧装订区画密封线，学生填写栏竖排在线外；教师版不带"
      />
      {!compact && (
        <small className="muted">
          {size.hint}
          {size.columns > 1 ? '。双栏：每栏单独编页码，题目按栏排，放不下整题移到下一栏' : ''}
        </small>
      )}
    </div>
  );
}
