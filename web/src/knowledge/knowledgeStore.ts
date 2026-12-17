// 知识点库全局通知与 AI 自动收录协调器：
// - 维护「自动收录 AI 识别与出题知识点」开关（默认开启，持久化到 localStorage）；
// - 任一模块（AI 识别、AI 出题、补全知识点、题库识图、手动增删改）更新知识点库后立即刷新建议缓存并通知 KnowledgeDrawer。
import { useSyncExternalStore } from 'react';
import { normalizeKnowledgePoints } from '../ai/knowledge';
import { invalidateKnowledgeIndex } from '../ai/useKnowledgeSuggest';
import { store } from '../board/store';
import { upsertKnowledgeLibrary, type KnowledgeLibrarySource } from './api';

const PREF_KEY = 'wb:autoCollectKp';

function readAutoCollect(): boolean {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    return raw == null ? true : JSON.parse(raw) !== false;
  } catch {
    return true;
  }
}

interface KnowledgeStoreState {
  version: number;
  autoCollect: boolean;
  lastCaptured: { points: string[]; source: KnowledgeLibrarySource; at: number } | null;
}

let state: KnowledgeStoreState = {
  version: 0,
  autoCollect: typeof localStorage !== 'undefined' ? readAutoCollect() : true,
  lastCaptured: null,
};

const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

function patch(p: Partial<KnowledgeStoreState>) {
  state = { ...state, ...p };
  emit();
}

export const knowledgeStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },

  setAutoCollect(v: boolean) {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(v));
    } catch {
      /* ignore */
    }
    patch({ autoCollect: v });
  },

  /** 手动或后台改动知识点库后，清除自动补全缓存并通知 UI 刷新。 */
  bump() {
    invalidateKnowledgeIndex();
    patch({ version: state.version + 1 });
  },
};

export function useKnowledgeStore(): KnowledgeStoreState {
  return useSyncExternalStore(knowledgeStore.subscribe, knowledgeStore.get);
}

/**
 * 将 AI 识别 / AI 出题 / AI 补全 / 手动标注产生的知识点直接收录到知识点库（全局 + 当前白板）。
 * - 演示教程板书绝不写入；
 * - 离线或请求失败时静默忽略，不打断出题流程。
 */
export async function autoIngestKnowledge(input: {
  points: readonly string[];
  subject?: string;
  grade?: string;
  boardId?: string;
  source: KnowledgeLibrarySource;
  /** true 时忽略 autoCollect 开关（用于手动编辑题卡） */
  force?: boolean;
}): Promise<{ addedGlobal: number; addedBoard: number; points: string[] } | null> {
  if (store.board.tutorial) return null;
  if (!input.force && !state.autoCollect) return null;
  const clean = normalizeKnowledgePoints([...input.points], 30);
  if (!clean.length) return null;
  try {
    const res = await upsertKnowledgeLibrary({
      points: clean,
      subject: input.subject ?? store.board.subject,
      grade: input.grade,
      source: input.source,
      boardId: input.boardId,
      addToGlobal: true,
      addToBoard: Boolean(input.boardId),
    });
    invalidateKnowledgeIndex();
    patch({
      version: state.version + 1,
      ...(res.addedGlobal > 0 || res.addedBoard > 0
        ? { lastCaptured: { points: res.points, source: input.source, at: Date.now() } }
        : {}),
    });
    if (res.addedGlobal > 0 && typeof setTimeout === 'function') {
      // 服务端后台防抖织网后再次刷新订阅者，让已打开的知识图谱视图同步展示新关系
      setTimeout(() => {
        patch({ version: state.version + 1 });
      }, 2200);
    }
    return res;
  } catch {
    return null;
  }
}
