// 题库文件夹批量导入全局状态存储（脱离 BankDrawer / BankFolderImport 生命周期）：
// - 启动时自动探测后台运行中或已暂停的导入任务，并在主面板（工具栏 + 底部状态浮条）实时展示进度；
// - 统一维护 SSE 订阅，避免抽屉关闭后丢失实时状态或重复建连。
import { useSyncExternalStore } from 'react';
import { ui } from '../ui/uiStore';
import { showModelError } from '../ui/ModelErrorDialog';
import {
  getBankImportJob,
  listBankImportJobs,
  pauseBankImportJob,
  startBankImportJob,
  subscribeBankImportEvents,
} from './api';
import type { BankImportItem, BankImportJob } from './types';

export interface BankImportGlobalState {
  /** 当前展示在主面板/抽屉横幅的任务（running / paused，或刚结束尚未被用户关闭提示的 completed / failed） */
  job: BankImportJob | null;
  /** 正在处理中的文件（用于主面板展示当前文件名/分块进度） */
  currentItem: BankImportItem | null;
  /** 后台导入结束且用户尚未查看或忽略 */
  unreadDone: boolean;
  /** 用户是否已暂时收起主面板上「已暂停」任务的浮条（工具栏圆点仍保留） */
  dismissedPausedId: string | null;
  /** 文件夹导入详情弹窗是否正处于打开状态 */
  dialogOpen: boolean;
  /** 操作中（暂停/继续） */
  busy: boolean;
  /** 仅用于通知外部（如 BankDrawer）有批次完成/取消需要刷新题库列表 */
  completedVersion: number;
}

type Notify = (msg: string, kind?: 'info' | 'error') => void;

let state: BankImportGlobalState = {
  job: null,
  currentItem: null,
  unreadDone: false,
  dismissedPausedId: null,
  dialogOpen: false,
  busy: false,
  completedVersion: 0,
};

const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

function patch(p: Partial<BankImportGlobalState>) {
  state = { ...state, ...p };
  emit();
}

let notifyFn: Notify | null = null;
let sseJobId: string | null = null;
let sseUnsub: (() => void) | null = null;
let browserAbortHandler: (() => void) | null = null;
let lastFinishedKey: string | null = null;

function stopSse() {
  if (sseUnsub) {
    sseUnsub();
    sseUnsub = null;
  }
  sseJobId = null;
}

function pickProcessingItem(items: BankImportItem[]): BankImportItem | null {
  return items.find((it) => it.status === 'processing') ?? null;
}

function handleJobFinished(job: BankImportJob, alertOnFailure = true) {
  stopSse();
  const finishKey = `${job.id}:${job.status}:${job.updatedAt}`;
  if (lastFinishedKey === finishKey) return;
  lastFinishedKey = finishKey;

  const isFinal = job.status === 'completed' || job.status === 'failed';
  const inMainPanel = !state.dialogOpen && !ui.get().bankOpen;
  const shouldMarkUnread = isFinal && inMainPanel;
  patch({
    job: shouldMarkUnread ? job : null,
    currentItem: null,
    unreadDone: shouldMarkUnread,
    completedVersion: state.completedVersion + 1,
  });
  if (isFinal) {
    if (alertOnFailure && (job.status === 'failed' || job.stats.failedFiles > 0)) {
      void getBankImportJob(job.id)
        .then((res) => {
          const failedItems = res.items.filter((it) => it.status === 'failed');
          const details = failedItems.map((it) => `${it.relPath}：${it.errorMessage || it.errorCode || '处理失败'}`);
          const firstCode = failedItems.find((it) => it.errorCode)?.errorCode ?? '';
          const summary =
            job.lastError ||
            failedItems[0]?.errorMessage ||
            `「${job.folderName}」入库 ${job.stats.importedQuestions} 题，${job.stats.failedFiles} 个文件处理失败`;
          showModelError({
            task: '题库批量导入',
            error: firstCode ? { code: firstCode, message: summary } : summary,
            details,
          });
        })
        .catch(() => {
          showModelError({
            task: '题库批量导入',
            error: job.lastError || `「${job.folderName}」入库 ${job.stats.importedQuestions} 题，${job.stats.failedFiles} 个文件处理失败`,
          });
        });
    } else if (!state.dialogOpen && notifyFn && job.status === 'completed') {
      notifyFn(`题库导入完成：「${job.folderName}」共入库 ${job.stats.importedQuestions} 题`);
    }
  }
}

function ensureSse(job: BankImportJob | null) {
  if (!job || job.status !== 'running') {
    stopSse();
    return;
  }
  if (sseJobId === job.id && sseUnsub) return;
  stopSse();
  sseJobId = job.id;
  sseUnsub = subscribeBankImportEvents(job.id, (ev) => {
    // 若订阅期间已切换为其他任务，忽略旧流事件
    if (sseJobId !== job.id) return;
    if (ev.event === 'snapshot') {
      const nextJob = ev.data.job;
      if (nextJob.status === 'completed' || nextJob.status === 'failed' || nextJob.status === 'cancelled') {
        handleJobFinished(nextJob);
      } else {
        patch({
          job: nextJob,
          currentItem: pickProcessingItem(ev.data.items),
        });
      }
    } else if (ev.event === 'job_status') {
      const nextJob = ev.data;
      if (nextJob.status === 'completed' || nextJob.status === 'failed' || nextJob.status === 'cancelled') {
        handleJobFinished(nextJob);
      } else {
        patch({
          job: nextJob,
          ...(nextJob.status !== 'running' ? { currentItem: null } : {}),
        });
        if (nextJob.status !== 'running') stopSse();
      }
    } else if (ev.event === 'job_done') {
      handleJobFinished(ev.data);
    } else if (ev.event === 'item_update' || ev.event === 'item_progress') {
      const item = ev.data;
      if (item.status === 'processing') {
        patch({ currentItem: item });
      } else if (state.currentItem?.id === item.id) {
        patch({ currentItem: null });
      }
      // 同步拉取一次最新统计，确保进度条与入库题数在每个文件完成时立刻刷新
      if (ev.event === 'item_update' && (item.status === 'done' || item.status === 'failed')) {
        void getBankImportJob(job.id)
          .then((res) => {
            if (state.job?.id !== job.id) return;
            if (res.job.status === 'running' || res.job.status === 'paused') {
              patch({
                job: res.job,
                currentItem: pickProcessingItem(res.items) ?? (state.currentItem?.id === item.id ? null : state.currentItem),
              });
            }
          })
          .catch(() => undefined);
      }
    }
  });
}

/** 计算任务百分比进度（0–100）。 */
export function bankImportProgressPct(job: BankImportJob): number {
  const activeFiles = Math.max(1, job.stats.selectedFiles - job.stats.skippedFiles);
  const finishedFiles = job.stats.doneFiles + job.stats.failedFiles;
  if (job.stats.totalChunks > 0) {
    return Math.min(100, Math.round((job.stats.doneChunks / job.stats.totalChunks) * 100));
  }
  return Math.min(100, Math.round((finishedFiles / activeFiles) * 100));
}

export const bankImportStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },

  configure(notify: Notify) {
    notifyFn = notify;
  },

  setDialogOpen(open: boolean) {
    if (state.dialogOpen === open) return;
    patch({
      dialogOpen: open,
      // 打开详情弹窗后视为已读完成提示
      ...(open && state.unreadDone ? { unreadDone: false } : {}),
    });
  },

  setBrowserAbortHandler(fn: (() => void) | null) {
    browserAbortHandler = fn;
  },

  /** 从后端拉取最新任务列表，同步正在运行或已暂停的导入任务。 */
  async refresh(): Promise<void> {
    try {
      const res = await listBankImportJobs();
      const running = res.jobs.find((j) => j.status === 'running') ?? null;
      const paused = res.jobs.find((j) => j.status === 'paused') ?? null;
      const active = running ?? paused;

      if (active) {
        const sameJob = state.job?.id === active.id;
        patch({
          job: active,
          unreadDone: false,
          ...(active.status === 'running' ? { dismissedPausedId: null } : {}),
          ...(!sameJob || active.status !== 'running' ? { currentItem: null } : {}),
        });
        ensureSse(active);
      } else {
        stopSse();
        // 若之前显示的是 running 任务但现在列表里已不是 running，查一次该任务最终状态以展示完成提示
        if (state.job && state.job.status === 'running') {
          const prev = res.jobs.find((j) => j.id === state.job?.id);
          if (prev && (prev.status === 'completed' || prev.status === 'failed')) {
            handleJobFinished(prev);
            return;
          }
        }
        // 保留未读的完成提示，其余清空
        if (!state.unreadDone) {
          patch({ job: null, currentItem: null });
        }
      }
    } catch {
      /* 离线或服务未就绪时静默忽略 */
    }
  },

  /** 由 BankFolderImport / BankDrawer 主动同步任务最新快照。 */
  syncJob(job: BankImportJob | null, currentItem?: BankImportItem | null) {
    if (!job) {
      if (!state.unreadDone) {
        stopSse();
        patch({ job: null, currentItem: null });
      }
      return;
    }
    if (job.status === 'running' || job.status === 'paused') {
      patch({
        job,
        unreadDone: false,
        ...(job.status === 'running' ? { dismissedPausedId: null } : {}),
        ...(currentItem !== undefined ? { currentItem } : job.status !== 'running' ? { currentItem: null } : {}),
      });
      ensureSse(job);
      return;
    }
    if (job.status === 'cancelled') {
      if (state.job?.id === job.id) {
        stopSse();
        patch({ job: null, currentItem: null, unreadDone: false, completedVersion: state.completedVersion + 1 });
      }
      return;
    }
    if (job.status === 'completed' || job.status === 'failed') {
      const wasRunning = state.job?.id === job.id && state.job.status === 'running';
      if (state.job?.id === job.id || !state.job) {
        handleJobFinished(job, wasRunning);
      }
    }
  },

  /** 若删除了某个任务记录，清理全局引用。 */
  onJobDeleted(jobId: string) {
    if (state.job?.id === jobId) {
      stopSse();
      patch({ job: null, currentItem: null, unreadDone: false });
    }
  },

  /** 在主面板或抽屉中暂停任务。 */
  async pause(jobId?: string): Promise<void> {
    const id = jobId ?? state.job?.id;
    if (!id || state.busy) return;
    patch({ busy: true });
    try {
      browserAbortHandler?.();
      const res = await pauseBankImportJob(id);
      stopSse();
      patch({ job: res.job, currentItem: null, dismissedPausedId: null });
      notifyFn?.('已暂停题库导入并保存断点，随时可继续');
    } catch (e) {
      notifyFn?.(`暂停失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      patch({ busy: false });
    }
  },

  /** 在主面板或抽屉中继续本地目录导入任务。 */
  async resume(jobId?: string): Promise<void> {
    const id = jobId ?? state.job?.id;
    if (!id || state.busy) return;
    patch({ busy: true });
    try {
      const res = await startBankImportJob(id);
      patch({ job: res.job, unreadDone: false, dismissedPausedId: null });
      ensureSse(res.job);
    } catch (e) {
      notifyFn?.(`继续导入失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      patch({ busy: false });
    }
  },

  /** 打开题库抽屉查看后清除「导入完成」未读提示。 */
  markSeen() {
    if (state.unreadDone) {
      patch({ job: null, currentItem: null, unreadDone: false });
    }
  },

  /** 忽略/收起主面板完成提示或已暂停浮条。 */
  dismiss() {
    if (!state.job) return;
    if (state.unreadDone || state.job.status === 'completed' || state.job.status === 'failed') {
      patch({ job: null, currentItem: null, unreadDone: false });
    } else if (state.job.status === 'paused') {
      patch({ dismissedPausedId: state.job.id });
    }
  },
};

export function useBankImport(): BankImportGlobalState {
  return useSyncExternalStore(bankImportStore.subscribe, bankImportStore.get);
}
