// 知识点标签行：题卡、草稿、组卷工作台共用。收起显示（最多 max 个，其余为「+N」），完整列表在检查器里。
import { kpVisible } from '../ai/knowledge';

interface Props {
  points: readonly string[];
  /** 最多显示几个（其余折叠为 +N） */
  max?: number;
  /** 每行可用的大致字数（超出则提前折叠），默认 22 */
  budget?: number;
  size?: 'sm' | 'md';
  /** 点击某个知识点（打开「按此知识点再出题」菜单）；不传 = 纯展示 */
  onPick?: (point: string, x: number, y: number, keyboard: boolean) => void;
  /** 点击 +N（通常打开检查器） */
  onMore?: () => void;
  /** 筛选中的知识点：高亮 */
  active?: string | null;
}

export function KpChips({ points, max = 3, budget = 22, size = 'sm', onPick, onMore, active }: Props) {
  if (!points.length) return null;
  const { shown, hidden } = kpVisible(points, max, budget);
  return (
    <div className={`kp-chips is-${size}`} role="list" aria-label={`知识点：${points.join('、')}`}>
      {shown.map((p) =>
        onPick ? (
          <button
            key={p}
            role="listitem"
            className={`kp-chip ${active === p ? 'is-active' : ''}`}
            title={`知识点：${p}（点击：按此知识点再出题…）`}
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              onPick(p, r.left, r.bottom + 4, e.detail === 0);
            }}
          >
            {p}
          </button>
        ) : (
          <span key={p} role="listitem" className={`kp-chip ${active === p ? 'is-active' : ''}`} title={`知识点：${p}`}>
            {p}
          </span>
        ),
      )}
      {hidden > 0 &&
        (onMore ? (
          <button className="kp-chip is-more" title={points.slice(shown.length).join('、')} onClick={(e) => (e.stopPropagation(), onMore())}>
            +{hidden}
          </button>
        ) : (
          <span className="kp-chip is-more" title={points.slice(shown.length).join('、')}>
            +{hidden}
          </span>
        ))}
    </div>
  );
}
