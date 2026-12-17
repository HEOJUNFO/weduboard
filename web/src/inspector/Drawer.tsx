// 检查器抽屉：单一用途（读写一道题 / 出题详情 / 题目树），显式「返回」栈，取代原来几个侧栏之间的隐式互斥。
// 固定在右侧（投屏时不显示）。「图」页签自动加宽。组卷工作台中以浮层形式盖在工作台右侧。
import { useEffect } from 'react';
import { Icon } from '../ui/icons';
import { ui, useUi, type DrawerEntry } from '../ui/uiStore';
import type { ViewEnv } from '../ui/display';
import type { HealthState } from '../ai/AiStatus';
import { SessionDetail } from './SessionDetail';
import { QuestionInspector } from './QuestionInspector';
import { BranchCustom } from './BranchCustom';
import { TreePanel } from '../cards/TreePanel';

interface Props {
  env: ViewEnv;
  health: HealthState;
  online: boolean;
  onRefreshHealth: () => void;
  aiReady: { ok: boolean; reason?: string; detail?: string; kind?: 'config' | 'net' | 'auth'; imageModel?: string | null };
  notify: (m: string, k?: 'info' | 'error') => void;
  examAllowed: boolean;
}

const TITLE: Record<DrawerEntry['kind'], { icon: string; text: string }> = {
  session: { icon: 'spark', text: '出题详情' },
  draft: { icon: 'check', text: '审核草稿' },
  card: { icon: 'edit', text: '题目检查器' },
  item: { icon: 'paper', text: '试卷题目' },
  tree: { icon: 'tree', text: '题目树' },
  branch: { icon: 'branch', text: '继续出题 · 自定义' },
};

export function Drawer({ env, health, online, onRefreshHealth, aiReady, notify, examAllowed }: Props) {
  const u = useUi();
  const top = u.drawer[u.drawer.length - 1];
  useEffect(() => {
    if (!top) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const t = e.target as HTMLElement;
      if (t.closest?.('input, textarea, select')) return;
      if (document.querySelector('.choice-backdrop, .ui-menu, .ctx-menu')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (u.drawer.length > 1) ui.back();
      else ui.closeDrawer();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [top, u.drawer.length]);
  if (!top || env === 'present') return null;
  const wide = top.kind === 'card' && top.tab === 'figure';
  const t = TITLE[top.kind];
  const prev = u.drawer[u.drawer.length - 2];
  return (
    <aside className={`drawer side-right ${wide ? 'is-wide' : ''} env-${env} ${u.examOpen ? 'over-exam' : ''}`} aria-label={t.text}>
      <header className="drawer-head">
        {prev ? (
          <button className="btn-ghost btn-sm" onClick={() => ui.back()} title={`返回：${TITLE[prev.kind].text}（Esc）`}>
            ← {TITLE[prev.kind].text}
          </button>
        ) : null}
        <div className="panel-title">
          <Icon name={t.icon} size={17} /> {t.text}
        </div>
        <span className="spacer" />
        <button className="tb-btn" aria-label="关闭" title="关闭（Esc）" onClick={() => ui.closeDrawer()}>
          <Icon name="close" size={18} />
        </button>
      </header>
      {top.kind === 'session' && <SessionDetail health={health} online={online} onRefreshHealth={onRefreshHealth} />}
      {(top.kind === 'draft' || top.kind === 'card' || top.kind === 'item') && <QuestionInspector entry={top} env={env} aiReady={aiReady} notify={notify} examAllowed={examAllowed} />}
      {top.kind === 'branch' && <BranchCustom cardId={top.cardId} aiReady={aiReady} notify={notify} />}
      {top.kind === 'tree' && (
        <TreePanel
          focusId={top.focus}
          onFocus={(id) => ui.replaceTop({ kind: 'tree', focus: id })}
          onBranch={(id) => ui.open({ kind: 'card', id, tab: 'branch' }, true)}
          onEdit={(id) => ui.open({ kind: 'card', id }, true)}
          aiReady={aiReady}
        />
      )}
    </aside>
  );
}
