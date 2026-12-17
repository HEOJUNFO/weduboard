// 拖动过程中的「临时几何」：画布上正在移动/缩放的元素、正在拖动的题卡。
// 这些状态不进入 BoardStore（不触发自动保存、不进撤销栈），松手时才一次性提交。
// 订阅者（题卡连线）在每个动画帧最多收到一次通知（rAF 合帧），与画布重绘同步。
import type { BoardElement } from './types';

export interface LiveMoving {
  ids: ReadonlySet<string>;
  dx: number;
  dy: number;
}

class LiveState {
  /** 选择工具拖动中的元素与世界坐标位移 */
  moving: LiveMoving | null = null;
  /** 正在缩放等的元素临时替身（id → 新元素） */
  overrides: ReadonlyMap<string, BoardElement> = new Map();
  /** 正在拖动的题卡（id → 世界坐标位移）；多指同时拖动多张题卡时可有多项 */
  cards: ReadonlyMap<string, { dx: number; dy: number }> = new Map();
  version = 0;
  private listeners = new Set<() => void>();
  private raf = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getVersion = () => this.version;

  private notify() {
    if (this.raf) return;
    const run = () => {
      this.raf = 0;
      this.version++;
      for (const fn of this.listeners) fn();
    };
    if (typeof requestAnimationFrame === 'function') this.raf = requestAnimationFrame(run);
    else run();
  }

  setMoving(m: LiveMoving | null) {
    if (!m && !this.moving) return;
    this.moving = m;
    this.notify();
  }

  setOverride(el: BoardElement | null, id?: string) {
    const next = new Map(this.overrides);
    if (el) next.set(el.id, el);
    else if (id) next.delete(id);
    else if (!next.size) return;
    else next.clear();
    this.overrides = next;
    this.notify();
  }

  setCard(id: string, d: { dx: number; dy: number } | null) {
    if (!d && !this.cards.has(id)) return;
    const next = new Map(this.cards);
    if (d) next.set(id, d);
    else next.delete(id);
    this.cards = next;
    this.notify();
  }

  /** 立即同步通知（松手提交后清除临时状态，避免与新位置错开一帧） */
  flushNow() {
    if (this.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.version++;
    for (const fn of this.listeners) fn();
  }

  reset() {
    this.moving = null;
    this.overrides = new Map();
    this.cards = new Map();
    this.flushNow();
  }
}

export const live = new LiveState();
