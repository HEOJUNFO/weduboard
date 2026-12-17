// 教研编排台全局运行态（脱离 CommandBar 生命周期，支持关闭弹窗后在后台持续流式执行与状态播报）。
import { useSyncExternalStore } from 'react';
import { uid } from '../lib/id';
import { flushAutosave } from '../persistence/autosave';
import { ui } from '../ui/uiStore';
import { showModelError } from '../ui/ModelErrorDialog';
import {
  runHarnessTaskStream,
  type HarnessProposal,
  type HarnessRunStep,
} from './api';

export interface HarnessRunState {
  running: boolean;
  goal: string;
  skillId: string;
  steps: HarnessRunStep[];
  proposal: HarnessProposal | null;
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  /** 后台完成但用户尚未重新打开编排台查看 */
  unreadDone: boolean;
}

export interface StartHarnessInput {
  goal: string;
  skillId?: string;
  boardId?: string;
  subject: string;
  grade?: string;
  selectedCardIds?: string[];
  autoFigure?: boolean;
}

type Notify = (msg: string, kind?: 'info' | 'error') => void;

let state: HarnessRunState = {
  running: false,
  goal: '',
  skillId: '',
  steps: [],
  proposal: null,
  error: null,
  startedAt: null,
  finishedAt: null,
  unreadDone: false,
};

let activeAbort: AbortController | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function patch(p: Partial<HarnessRunState>) {
  state = { ...state, ...p };
  emit();
}

export const harnessRunStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },

  setDraft(goal: string, skillId?: string) {
    patch({ goal, ...(skillId !== undefined ? { skillId } : {}) });
  },

  setProposal(proposal: HarnessProposal | null) {
    patch({ proposal, unreadDone: false, error: null });
  },

  clearProposal() {
    patch({ proposal: null, unreadDone: false, error: null });
  },

  markSeen() {
    if (state.unreadDone) patch({ unreadDone: false });
  },

  stop() {
    activeAbort?.abort();
  },

  async start(input: StartHarnessInput, notify: Notify, onFinished?: () => void): Promise<void> {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    const ac = new AbortController();
    activeAbort = ac;

    patch({
      running: true,
      goal: input.goal,
      skillId: input.skillId ?? '',
      steps: [],
      proposal: null,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
      unreadDone: false,
    });

    // 先把当前板书最新题卡同步落盘，便于后端编排器读取最新板书上下文
    await flushAutosave().catch(() => undefined);
    if (ac.signal.aborted) {
      if (activeAbort === ac) {
        activeAbort = null;
        patch({ running: false, finishedAt: Date.now() });
      }
      return;
    }

    try {
      const res = await runHarnessTaskStream(
        {
          idempotencyKey: uid('orch_'),
          goal: input.goal,
          skillId: input.skillId || undefined,
          boardId: input.boardId,
          subject: input.subject,
          grade: input.grade,
          selectedCardIds: input.selectedCardIds,
          autoFigure: input.autoFigure,
        },
        {
          onStep: (st) => {
            if (activeAbort !== ac) return;
            patch({ steps: [...state.steps, st] });
          },
          onProposal: (prop) => {
            if (activeAbort !== ac) return;
            patch({ proposal: prop });
          },
        },
        ac.signal,
      );
      if (activeAbort !== ac) return;
      const inBg = !ui.get().commandOpen;
      patch({
        running: false,
        proposal: res,
        finishedAt: Date.now(),
        unreadDone: inBg,
      });
      if (inBg) {
        notify('教研编排已完成，点击底部提示或「教研台」查看待确认提案');
      }
      onFinished?.();
    } catch (e) {
      if (activeAbort !== ac) return;
      if (ac.signal.aborted) {
        patch({ running: false, finishedAt: Date.now() });
        notify('已中止编排任务');
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        patch({ running: false, error: msg, finishedAt: Date.now() });
        showModelError({ task: '教研编排任务', error: e });
      }
    } finally {
      if (activeAbort === ac) activeAbort = null;
    }
  },
};

export function useHarnessRun(): HarnessRunState {
  return useSyncExternalStore(harnessRunStore.subscribe, harnessRunStore.get);
}
