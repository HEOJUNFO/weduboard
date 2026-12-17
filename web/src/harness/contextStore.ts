// 当前激活的教学进度护栏卡前端轻量状态同步（供工具栏徽标与设置面板实时联动）。
import { useSyncExternalStore } from 'react';
import { activateTeachingContext, listTeachingContexts, type TeachingContextItem } from './api';
import type { SubjectId } from '../subjects/subjects';

interface ContextState {
  itemsBySubject: Partial<Record<SubjectId, TeachingContextItem[]>>;
  loading: boolean;
}

let state: ContextState = {
  itemsBySubject: {},
  loading: false,
};

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

export const teachingContextStore = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  async refresh(subject: SubjectId) {
    state = { ...state, loading: true };
    emit();
    try {
      const res = await listTeachingContexts(subject);
      state = {
        loading: false,
        itemsBySubject: { ...state.itemsBySubject, [subject]: res.items },
      };
      emit();
    } catch {
      state = { ...state, loading: false };
      emit();
    }
  },
  setItems(subject: SubjectId, items: TeachingContextItem[]) {
    state = {
      ...state,
      itemsBySubject: { ...state.itemsBySubject, [subject]: items },
    };
    emit();
  },
  async activate(subject: SubjectId, id: string | null) {
    const res = await activateTeachingContext(subject, id);
    state = {
      ...state,
      itemsBySubject: { ...state.itemsBySubject, [subject]: res.items },
    };
    emit();
    return res.active;
  },
};

export function useTeachingContexts(subject: SubjectId) {
  const s = useSyncExternalStore(teachingContextStore.subscribe, teachingContextStore.get);
  const items = s.itemsBySubject[subject] ?? [];
  const active = items.find((c) => c.isActive) ?? null;
  return { items, active, loading: s.loading };
}
