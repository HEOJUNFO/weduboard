import { useEffect, useRef, useState } from 'react';
import { composeSnapshot, type MaskRect, type Snapshot } from './snapshot';
import { Icon } from '../ui/icons';

interface Props {
  snapshot: Snapshot;
  masks: MaskRect[];
  onMasks: (m: MaskRect[]) => void;
  /** 低置信区域高亮（快照像素坐标） */
  marks?: { id: string; px: [number, number, number, number] }[];
  editable: boolean;
}

/** 「将发送给 AI 的内容」预览：所见即所发（区域编号 + 遮挡块）。可拖拽添加遮挡。 */
export function SnapshotPreview({ snapshot, masks, onMasks, marks = [], editable }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [masking, setMasking] = useState(false);
  const [draft, setDraft] = useState<MaskRect | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const composed = composeSnapshot(snapshot, draft ? [...masks, draft] : masks);
    c.width = composed.width;
    c.height = composed.height;
    c.getContext('2d')!.drawImage(composed, 0, 0);
  }, [snapshot, masks, draft]);

  const toPx = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(snapshot.width, ((e.clientX - r.left) / r.width) * snapshot.width)),
      y: Math.max(0, Math.min(snapshot.height, ((e.clientY - r.top) / r.height) * snapshot.height)),
    };
  };

  return (
    <div className="snap">
      <div className={`snap-frame ${masking ? 'is-masking' : ''}`}>
        <canvas
          ref={ref}
          className="snap-canvas"
          onPointerDown={(e) => {
            if (!masking || !editable) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = toPx(e);
            setDraft({ ...start.current, w: 0, h: 0 });
          }}
          onPointerMove={(e) => {
            if (!start.current) return;
            const p = toPx(e);
            const s = start.current;
            setDraft({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
          }}
          onPointerUp={() => {
            if (draft && draft.w > 4 && draft.h > 4) onMasks([...masks, draft]);
            start.current = null;
            setDraft(null);
          }}
        />
        {marks.map((m) => (
          <div
            key={m.id}
            className="snap-mark"
            style={{
              left: `${(m.px[0] / snapshot.width) * 100}%`,
              top: `${(m.px[1] / snapshot.height) * 100}%`,
              width: `${(m.px[2] / snapshot.width) * 100}%`,
              height: `${(m.px[3] / snapshot.height) * 100}%`,
            }}
          >
            <span>{m.id}</span>
          </div>
        ))}
      </div>
      {editable && (
        <div className="snap-tools">
          <button className={`btn-plain btn-sm ${masking ? 'is-on' : ''}`} onClick={() => setMasking((v) => !v)}>
            <Icon name="mask" size={15} /> {masking ? '拖动框选要遮挡的部分' : '遮挡局部'}
          </button>
          <button className="btn-ghost btn-sm" disabled={!masks.length} onClick={() => onMasks(masks.slice(0, -1))}>
            撤销遮挡
          </button>
          <button className="btn-ghost btn-sm" disabled={!masks.length} onClick={() => onMasks([])}>
            清除
          </button>
        </div>
      )}
    </div>
  );
}
