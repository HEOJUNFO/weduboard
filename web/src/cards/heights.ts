// 题卡 / 草稿的实测高度（DOM 渲染后由 ResizeObserver 上报，世界坐标单位）。
// 布局（落位、让位、整理）优先用实测高度，没有实测时退回估算。只在内存中。
import { useSyncExternalStore } from 'react';

const heights = new Map<string, number>();
let version = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;

export function reportHeight(id: string, h: number) {
  if (!Number.isFinite(h) || h <= 0) return;
  const prev = heights.get(id);
  if (prev != null && Math.abs(prev - h) < 2) return;
  heights.set(id, h);
  // 合并同一帧里的大量上报（例如换板书时所有题卡一起渲染）
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    version++;
    for (const l of listeners) l();
  }, 60);
}

export function forgetHeight(id: string) {
  heights.delete(id);
}

export const measuredHeight = (id: string) => heights.get(id);

export const heightsStore = {
  version: () => version,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

export function useHeightsVersion() {
  return useSyncExternalStore(heightsStore.subscribe, heightsStore.version);
}
