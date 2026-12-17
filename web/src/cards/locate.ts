import { store } from '../board/store';
import { estimateCardHeight } from './cardOps';
import type { QuestionCard } from './types';
import { revealCard } from './collapse';

/**
 * 在画布上定位题卡（右侧有侧栏时居中到左侧可见区域），并短暂高亮。
 * 题卡在已收起的分支里时，先展开它已收起的祖先（否则定位到的是看不见的题卡）。返回展开的节点数。
 */
export function locateCard(c: QuestionCard): number {
  const opened = revealCard(c.id);
  const vp = store.board.viewport;
  const visibleW = Math.max(320, window.innerWidth - Math.min(440, window.innerWidth));
  const h = estimateCardHeight(c.question);
  const cx = c.x + c.w / 2;
  const cy = c.y + h / 2;
  store.setViewport({ ...vp, x: cx - visibleW / 2 / vp.zoom, y: cy - window.innerHeight / 2 / vp.zoom });
  store.setHighlights([{ bbox: { minX: c.x - 8, minY: c.y - 8, maxX: c.x + c.w + 8, maxY: c.y + h + 8 }, color: '#2b59c3', dashed: true, label: '题卡' }]);
  window.setTimeout(() => {
    if (store.highlights.length === 1 && store.highlights[0].label === '题卡') store.setHighlights([]);
  }, 1600);
  return opened;
}
