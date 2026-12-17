// 题库导入主面板状态浮条：当文件夹批量导入在后台运行、已暂停或刚完成时，在主面板底部居中展示实时进度与快捷操作。
import { Icon } from '../ui/icons';
import { ui, useUi } from '../ui/uiStore';
import { bankImportProgressPct, bankImportStore, useBankImport } from './importStore';

function shortFileName(relPath: string): string {
  const parts = relPath.split('/').filter(Boolean);
  return parts[parts.length - 1] || relPath;
}

export function BankImportPill({ hidden }: { hidden?: boolean }) {
  const st = useBankImport();
  const u = useUi();

  // 投屏/教程、导入弹窗打开或题库抽屉已打开（抽屉顶部自带导入横幅）时不重复展示
  if (hidden || st.dialogOpen || u.bankOpen) return null;
  const job = st.job;
  if (!job) return null;

  const isRunning = job.status === 'running';
  const isPaused = job.status === 'paused' && st.dismissedPausedId !== job.id;
  const isDone = (job.status === 'completed' || job.status === 'failed') && st.unreadDone;
  if (!isRunning && !isPaused && !isDone) return null;

  const pct = bankImportProgressPct(job);
  const doneFiles = job.stats.doneFiles;
  const totalFiles = job.stats.selectedFiles;
  const imported = job.stats.importedQuestions;
  const failed = job.stats.failedFiles;

  if (isRunning) {
    const cur = st.currentItem;
    const curLabel = cur
      ? ` · 处理 ${shortFileName(cur.relPath)}${cur.chunkTotal > 1 ? ` (${cur.chunkDone}/${cur.chunkTotal})` : ''}`
      : '';
    return (
      <div className="bg-run-pill bfi-main-pill is-running" role="status" aria-live="polite">
        <span className="spinner" />
        <span className="bg-run-text">
          <strong>题库导入中 · {job.folderName}</strong>
          <small>
            {doneFiles}/{totalFiles} 文件 · 已入库 {imported} 题{curLabel}
          </small>
        </span>
        <span className="bg-run-time">{pct}%</span>
        <button type="button" className="btn-plain btn-sm" onClick={() => ui.openBankImport(job.id)}>
          详情
        </button>
        <button
          type="button"
          className="link-btn"
          disabled={st.busy}
          onClick={() => void bankImportStore.pause(job.id)}
        >
          暂停
        </button>
        <div className="bfi-main-bar" aria-hidden="true">
          <div className="bfi-main-bar-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  }

  if (isPaused) {
    return (
      <div className="bg-run-pill bfi-main-pill is-paused" role="status" aria-live="polite">
        <span className="bfi-main-icon is-paused" aria-hidden="true">
          <Icon name="pause" size={13} />
        </span>
        <span className="bg-run-text">
          <strong>题库导入已暂停 · {job.folderName}</strong>
          <small>
            断点已保存 · {doneFiles}/{totalFiles} 文件 · 已入库 {imported} 题
          </small>
        </span>
        {job.sourceMode === 'local_dir' && (
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={st.busy}
            onClick={() => void bankImportStore.resume(job.id)}
          >
            继续
          </button>
        )}
        <button type="button" className="btn-plain btn-sm" onClick={() => ui.openBankImport(job.id)}>
          详情
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="收起提示"
          title="收起提示（可随时从右上角「题库」继续）"
          onClick={() => bankImportStore.dismiss()}
        >
          <Icon name="close" size={14} />
        </button>
        <div className="bfi-main-bar" aria-hidden="true">
          <div className="bfi-main-bar-fill is-paused" style={{ width: `${pct}%` }} />
        </div>
      </div>
    );
  }

  const hasFail = failed > 0 || job.status === 'failed';
  return (
    <div className={`bg-run-pill bfi-main-pill ${hasFail ? 'is-warn' : 'is-done'}`} role="status" aria-live="polite">
      <span className={`bg-run-check ${hasFail ? 'is-warn' : ''}`} aria-hidden="true">
        <Icon name={hasFail ? 'folder' : 'check'} size={14} />
      </span>
      <span className="bg-run-text">
        <strong>{hasFail ? `题库导入结束（${failed} 个失败）` : '题库导入已完成'}</strong>
        <small>
          「{job.folderName}」已入库 {imported} 题
          {job.stats.duplicateQuestions > 0 ? ` · 跳过重复 ${job.stats.duplicateQuestions}` : ''}
        </small>
      </span>
      {hasFail || imported === 0 ? (
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={() => {
            bankImportStore.dismiss();
            ui.openBankImport(job.id);
          }}
        >
          查看详情
        </button>
      ) : (
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={() => {
            bankImportStore.dismiss();
            ui.openBankBatch(job.id, job.config.batchTag || job.folderName);
          }}
        >
          查看题库
        </button>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label="关闭提示"
        title="关闭提示"
        onClick={() => bankImportStore.dismiss()}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
