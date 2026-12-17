// 删除题卡（含题目树策略）：有子题时让老师明确选择保留子题还是整枝删除。
import { store } from '../board/store';
import { askChoice, askConfirm } from '../ui/ChoiceDialog';
import { buildIndex, collapseInfo, descendants, removeFromTree } from './tree';

export async function deleteCardInteractive(id: string): Promise<boolean> {
  const idx = buildIndex(store.board.cards);
  const card = idx.byId.get(id);
  if (!card) return false;
  const desc = descendants(idx, id);
  if (!desc.length) {
    if (!(await askConfirm({ title: '删除题卡', message: '确定删除这张题卡？（已加入试卷的题目快照不受影响）', confirmLabel: '删除', danger: true }))) return false;
    store.replaceCards(removeFromTree(store.board.cards, id, 'keep-children').cards);
    return true;
  }
  const direct = idx.children.get(id)?.length ?? 0;
  const hidden = desc.filter((d) => collapseInfo(idx).hidden.has(d)).length;
  const v = await askChoice({
    title: '这道题下面还有子题',
    message: `它有 ${direct} 道直接子题、共 ${desc.length} 道子孙题${hidden ? `（其中 ${hidden} 道当前已收起，白板上看不到）` : ''}。已加入试卷的题目快照都不受影响。`,
    options: [
      { value: 'keep-children', label: card.parentId ? '只删这道，子题改挂到它的父题' : '只删这道，子题各自成为根题', kind: 'primary' },
      { value: 'cascade', label: `连同 ${desc.length} 道子孙题一起删除`, kind: 'danger' },
    ],
  });
  if (!v) return false;
  if (
    v === 'cascade' &&
    !(await askConfirm({
      title: '确认整枝删除',
      message: `确定删除这道题及其 ${desc.length} 道子孙题？此操作不可撤销。`,
      confirmLabel: '全部删除',
      danger: true,
    }))
  ) {
    return false;
  }
  // 弹窗期间题卡可能已变化：按当前题卡重新计算
  store.replaceCards(removeFromTree(store.board.cards, id, v).cards);
  return true;
}
