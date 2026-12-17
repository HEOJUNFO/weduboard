import { useEffect, useRef, useState } from 'react';
import { worldToScreen } from '../board/camera';
import { TEXT_FONT_FAMILY, TEXT_LINE_HEIGHT } from '../board/geometry';
import type { Viewport, Vec } from '../board/types';

interface Props {
  world: Vec;
  viewport: Viewport;
  fontSize: number;
  color: string;
  initial: string;
  onCommit: (text: string) => void;
  onCancel: () => void;
}

/** 在画布上方的就地文本输入框。Enter 换行，Ctrl/⌘+Enter 或点击别处完成，Esc 取消。 */
export function TextEditor({ world, viewport, fontSize, color, initial, onCommit, onCancel }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const s = worldToScreen(viewport, world);
  const fs = fontSize * viewport.zoom;

  useEffect(() => {
    const t = setTimeout(() => ref.current?.focus(), 0);
    return () => clearTimeout(t);
  }, []);

  const commit = () => {
    if (done.current) return;
    done.current = true;
    onCommit(value);
  };

  const lines = value.split('\n');
  return (
    <textarea
      ref={ref}
      className="text-editor"
      value={value}
      placeholder="输入文字"
      rows={lines.length}
      style={{
        left: s.x,
        top: s.y,
        fontSize: fs,
        lineHeight: TEXT_LINE_HEIGHT,
        fontFamily: TEXT_FONT_FAMILY,
        color,
        width: Math.max(...lines.map((l) => l.length), 4) * fs * 1.05 + 12,
      }}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          done.current = true;
          onCancel();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}
