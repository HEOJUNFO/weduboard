// 「按住查看」：按住 PEEK_HOLD_MS 后显示，松手/移出/被系统打断即隐藏。只给老师自己核对用。
import { useEffect, useRef, useState } from 'react';
import { PEEK_HOLD_MS } from './display';

export function usePeek() {
  const [peeking, setPeeking] = useState(false);
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
    setPeeking(false);
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const handlers = {
    onPointerDown: (e: React.PointerEvent) => {
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setHolding(true);
      timer.current = window.setTimeout(() => setPeeking(true), PEEK_HOLD_MS);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onLostPointerCapture: stop,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onKeyDown: (e: React.KeyboardEvent) => {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) setPeeking(true);
    },
    onKeyUp: stop,
    onBlur: stop,
  };
  return { peeking, holding, handlers };
}
