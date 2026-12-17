// 多选题卡（Ctrl/⌘/Shift + 点击）时底部的操作条：生成综合题 / 按知识点出题 / 加入试卷 / 取消。
import { useEffect } from 'react';
import { store } from '../board/store';
import { useStore } from '../board/useStore';
import { ui } from '../ui/uiStore';
import { Icon } from '../ui/icons';
import { addCardsToPaper } from '../exam/basketOps';
import { normalizeKnowledgePoints } from '../ai/knowledge';
import { MAX_SOURCES } from '../ai/compose';

export function MultiSelBar({ ids, aiOk, examAllowed, notify }: { ids: string[]; aiOk: boolean; examAllowed: boolean; notify: (m: string, k?: 'info' | 'error') => void }) {
  const cards = useStore((s) => s.board.cards);
  const sel = ids.map((id) => cards.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  // 换板 / 题卡被删：清掉失效的选择
  useEffect(() => {
    if (sel.length !== ids.length) ui.setCardSel(sel.map((c) => c.id));
  });
  if (!sel.length) return null;
  const points = normalizeKnowledgePoints(sel.flatMap((c) => normalizeKnowledgePoints(c.question.knowledgePoints)), 8);
  const tooMany = sel.length > MAX_SOURCES;
  return (
    <div className="multi-bar" role="toolbar" aria-label={`已选 ${sel.length} 张题卡`} onPointerDown={(e) => e.stopPropagation()}>
      <span className="multi-bar-n">已选 {sel.length} 张题卡</span>
      <button
        className="btn-primary btn-sm"
        disabled={!aiOk || tooMany}
        title={tooMany ? `综合题最多 ${MAX_SOURCES} 道来源题` : !aiOk ? 'AI 不可用' : '把这几道题的考点融合成新题（挂在它们下面，多条入线）'}
        onClick={() => ui.openCompose({ cardIds: sel.map((c) => c.id), synthesis: true })}
      >
        <Icon name="spark" size={14} /> 生成综合题
      </button>
      <button className="btn-plain btn-sm" disabled={!points.length} title={points.length ? points.join('、') : '选中的题还没有知识点'} onClick={() => ui.openCompose({ points })}>
        按知识点出题
      </button>
      {examAllowed && (
        <button className="btn-ghost btn-sm" onClick={() => void addCardsToPaper(sel, notify)}>
          <Icon name="paper" size={14} /> 加入试卷
        </button>
      )}
      <button className="icon-btn" aria-label="取消多选" title="取消多选（Esc）" onClick={() => ui.setCardSel([])}>
        <Icon name="close" size={15} />
      </button>
    </div>
  );
}

/** 供测试 / 其它模块：当前多选里仍存在的题卡。 */
export function selectedCards() {
  return ui.get().cardSel.map((id) => store.getCard(id)).filter(Boolean);
}
