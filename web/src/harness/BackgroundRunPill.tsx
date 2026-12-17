// 教研台后台执行状态浮条：当 CommandBar 收起至后台运行或已完成待采纳时，在屏幕底部居中展示实时进度。
import { useEffect, useState } from 'react';
import { Icon } from '../ui/icons';
import { ui, useUi } from '../ui/uiStore';
import { harnessRunStore, useHarnessRun } from './runStore';

export function BackgroundRunPill({ hidden }: { hidden?: boolean }) {
  const run = useHarnessRun();
  const u = useUi();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!run.running) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [run.running]);

  if (hidden || u.commandOpen) return null;
  const showRunning = run.running;
  const showReady = !run.running && Boolean(run.proposal) && run.unreadDone;
  if (!showRunning && !showReady) return null;

  const latestStep = run.steps[run.steps.length - 1]?.message;
  const sec = run.startedAt ? Math.max(0, Math.floor((now - run.startedAt) / 1000)) : 0;

  if (showRunning) {
    return (
      <div className="bg-run-pill is-running" role="status" aria-live="polite">
        <span className="spinner" />
        <span className="bg-run-text">
          <strong>教研台后台编排中</strong>
          <small>{latestStep || '正在规划与审校题目…'}</small>
        </span>
        <span className="bg-run-time">{sec}s</span>
        <button type="button" className="btn-plain btn-sm" onClick={() => ui.setCommandOpen(true)}>
          查看
        </button>
        <button type="button" className="link-btn danger" onClick={() => harnessRunStore.stop()}>
          停止
        </button>
      </div>
    );
  }

  return (
    <div className="bg-run-pill is-done" role="status" aria-live="polite">
      <span className="bg-run-check" aria-hidden="true">
        <Icon name="check" size={14} />
      </span>
      <span className="bg-run-text">
        <strong>教研提案已就绪</strong>
        <small>{run.proposal?.summary || '点击查看并确认采纳'}</small>
      </span>
      <button type="button" className="btn-primary btn-sm" onClick={() => ui.setCommandOpen(true)}>
        查看并采纳
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="忽略提示"
        title="稍后从「教研台」查看"
        onClick={() => harnessRunStore.markSeen()}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
