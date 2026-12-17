// 统一的右键菜单：白板与组卷工作台共用。键盘可用（↑↓ Home End、Enter/空格、Esc、首字跳转），
// 打开时焦点进菜单、关闭后回到原来的元素；始终完整落在视口内；点外部、滚动、缩放窗口即关闭。
// 触屏：useLongPress 在手指按住不动约 0.5 秒时打开（笔不触发，避免与书写冲突）。
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import { firstIndex, lastIndex, nextIndex, typeAhead, type MenuEntry } from './menuItems';
import { placeAtPoint } from './placement';

export interface OpenMenu {
  x: number;
  y: number;
  entries: MenuEntry[];
  onSelect: (id: string) => void;
  /** 无障碍名称 */
  label?: string;
  /** 由键盘（Shift+F10 / 菜单键）打开：默认高亮第一项 */
  keyboard?: boolean;
}

let current: (OpenMenu & { seq: number }) | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openContextMenu(m: OpenMenu) {
  if (!m.entries.some((e) => e.kind === 'item')) return;
  current = { ...m, seq: ++seq };
  emit();
}
export function closeContextMenu() {
  if (!current) return;
  current = null;
  emit();
}
export const contextMenuOpen = () => !!current;

function useMenu() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => current,
  );
}

export function ContextMenuHost() {
  const m = useMenu();
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!m) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const w = el?.offsetWidth ?? 240;
    const h = el?.offsetHeight ?? 300;
    setPos(placeAtPoint(m.x, m.y, { width: w, height: h }, window.innerWidth, window.innerHeight));
    setActive(m.keyboard ? firstIndex(m.entries) : -1);
    el?.focus({ preventScroll: true });
  }, [m]);

  useEffect(() => {
    if (!m) return;
    const down = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      closeContextMenu();
    };
    const close = () => closeContextMenu();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('wheel', close, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('wheel', close, { capture: true } as EventListenerOptions);
    };
  }, [m]);

  useEffect(() => {
    if (m) return;
    const f = returnFocus.current;
    returnFocus.current = null;
    if (f && document.contains(f) && typeof f.focus === 'function') f.focus({ preventScroll: true });
  }, [m]);

  if (!m) return null;
  const choose = (i: number) => {
    const e = m.entries[i];
    if (!e || e.kind !== 'item' || e.disabled) return;
    closeContextMenu();
    // 先关菜单再执行：动作里可能弹确认框或打开别的浮层
    queueMicrotask(() => m.onSelect(e.id));
  };
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === 'ArrowDown') setActive((a) => nextIndex(m.entries, a, 1));
    else if (k === 'ArrowUp') setActive((a) => nextIndex(m.entries, a < 0 ? m.entries.length : a, -1));
    else if (k === 'Home') setActive(firstIndex(m.entries));
    else if (k === 'End') setActive(lastIndex(m.entries));
    else if (k === 'Enter' || k === ' ') active >= 0 && choose(active);
    else if (k === 'Escape' || k === 'Tab') closeContextMenu();
    else if (k.length === 1) setActive((a) => typeAhead(m.entries, a, k));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const hasIcons = m.entries.some((e) => e.kind === 'item' && Boolean(e.icon));

  return createPortal(
    <div
      ref={ref}
      className={`ctx-menu ${hasIcons ? 'has-icons' : ''}`}
      role="menu"
      aria-label={m.label ?? '操作'}
      tabIndex={-1}
      style={{ left: pos?.left ?? m.x, top: pos?.top ?? m.y, maxHeight: pos?.maxHeight, visibility: pos ? 'visible' : 'hidden' }}
      onKeyDown={onKey}
      onContextMenu={(e) => e.preventDefault()}
      aria-activedescendant={active >= 0 ? `ctx-${m.seq}-${active}` : undefined}
    >
      {m.entries.map((e, i) =>
        e.kind === 'sep' ? (
          <div key={i} className="ctx-sep" role="separator" />
        ) : e.kind === 'label' ? (
          <div key={i} className="ctx-label">
            {e.text}
          </div>
        ) : (
          <div
            key={i}
            id={`ctx-${m.seq}-${i}`}
            role="menuitem"
            aria-disabled={e.disabled || undefined}
            className={`ctx-item ${i === active ? 'is-active' : ''} ${e.danger ? 'is-danger' : ''} ${e.disabled ? 'is-disabled' : ''}`}
            title={e.hint}
            onPointerEnter={() => !e.disabled && setActive(i)}
            onPointerLeave={() => setActive(-1)}
            onClick={() => choose(i)}
          >
            {hasIcons && <span className="ctx-icon">{e.icon ? <Icon name={e.icon} size={15} /> : null}</span>}
            <span className="ctx-text">
              {e.label}
              {e.disabled && e.hint && <small>{e.hint}</small>}
            </span>
            {e.shortcut && <kbd className="ctx-kbd">{e.shortcut}</kbd>}
          </div>
        ),
      )}
    </div>,
    document.body,
  );
}

export const LONG_PRESS_MS = 520;
const LONG_PRESS_SLOP = 8;

/**
 * 触屏长按 → 打开右键菜单。只响应手指（pen 用于书写、mouse 用右键）。
 * 返回的处理器挂在目标元素上；长按触发后会吞掉随后的 click，避免误触按钮。
 */
export function useLongPress(open: (x: number, y: number) => void) {
  const t = useRef<{ id: number; x: number; y: number; timer: number; fired: boolean } | null>(null);
  const clear = () => {
    if (t.current) clearTimeout(t.current.timer);
    t.current = null;
  };
  useEffect(() => clear, []);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      clear();
      const x = e.clientX;
      const y = e.clientY;
      const rec = { id: e.pointerId, x, y, fired: false, timer: 0 };
      rec.timer = window.setTimeout(() => {
        rec.fired = true;
        open(x, y);
      }, LONG_PRESS_MS);
      t.current = rec;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const r = t.current;
      if (r && r.id === e.pointerId && Math.hypot(e.clientX - r.x, e.clientY - r.y) > LONG_PRESS_SLOP) clear();
    },
    onPointerUp: () => {
      if (t.current && !t.current.fired) clear();
    },
    onPointerCancel: clear,
    onClickCapture: (e: React.MouseEvent) => {
      if (t.current?.fired) {
        e.preventDefault();
        e.stopPropagation();
        t.current = null;
      }
    },
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // 触屏长按时浏览器也会发 contextmenu：已经由计时器打开，就不重复
      if (t.current?.fired) return;
      clear();
      open(e.clientX, e.clientY);
    },
  };
}

/** 合并多组指针处理器（同名处理器依次调用）。 */
export function mergeHandlers<T extends Record<string, ((e: never) => void) | undefined>>(...hs: Partial<T>[]): T {
  const out: Record<string, (e: unknown) => void> = {};
  for (const h of hs)
    for (const [k, fn] of Object.entries(h)) {
      if (!fn) continue;
      const prev = out[k];
      out[k] = prev ? (e) => (prev(e), (fn as (e: unknown) => void)(e)) : (fn as (e: unknown) => void);
    }
  return out as unknown as T;
}
