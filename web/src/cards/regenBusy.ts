// 题卡「换一道」（单题重生成）的进行中状态：题卡、⋯ 菜单、检查器共用。
import { useSyncExternalStore } from 'react';
import { ApiFailure } from '../ai/api';
import { showModelError } from '../ui/ModelErrorDialog';
import { regenerateCard } from './regenerate';

let busy: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const regenBusy = {
  get: () => busy,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

export function useRegenBusy() {
  return useSyncExternalStore(regenBusy.subscribe, regenBusy.get);
}

export async function runRegenerate(id: string, aiReady: { ok: boolean; reason?: string }, notify: (m: string, k?: 'info' | 'error') => void) {
  if (!aiReady.ok) {
    notify(`无法换一道：${aiReady.reason ?? 'AI 不可用'}`, 'error');
    return;
  }
  if (busy.has(id)) return;
  busy = new Set(busy).add(id);
  emit();
  try {
    await regenerateCard(id, new AbortController().signal);
    notify('已换一道（替换本题内容，不新增子题），题卡回到「待审核」；旧版本可在检查器「版本」中回退');
  } catch (e) {
    if (e instanceof ApiFailure && (e.code === 'TUTORIAL' || e.code === 'NO_SOURCE')) {
      notify(`换一道失败：${e.message}`, 'error');
    } else {
      showModelError({ task: '换一道', error: e });
    }
  } finally {
    const n = new Set(busy);
    n.delete(id);
    busy = n;
    emit();
  }
}
