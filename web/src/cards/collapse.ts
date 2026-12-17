// 题目树节点的收起 / 展开操作（写入 card.collapsed，随板书自动保存与备份；白板与题目树侧栏同步）。
import { store } from '../board/store';
import { buildIndex, collapseInfo, collapsedAncestors, nodesWithChildren, setCollapsedIn } from './tree';

export function setCollapsed(ids: Iterable<string>, value: boolean) {
  const set = new Set(ids);
  if (!set.size) return;
  const next = setCollapsedIn(store.board.cards, set, value);
  if (next.some((c, i) => c !== store.board.cards[i])) store.replaceCards(next);
}

export function toggleCollapsed(id: string) {
  const c = store.getCard(id);
  if (c) setCollapsed([id], !c.collapsed);
}

/** 让题卡在白板上可见：展开它所有已收起的祖先。返回展开了几个节点。 */
export function revealCard(id: string): number {
  const up = collapsedAncestors(buildIndex(store.board.cards), id);
  setCollapsed(up, false);
  return up.length;
}

/** 当前白板上被收起而隐藏的题卡数 */
export function hiddenCardIds(): Set<string> {
  return collapseInfo(buildIndex(store.board.cards)).hidden;
}

export function collapseAll() {
  setCollapsed(nodesWithChildren(buildIndex(store.board.cards)), true);
}

export function expandAll() {
  setCollapsed(
    store.board.cards.filter((c) => c.collapsed).map((c) => c.id),
    false,
  );
}
