// 题图裁剪：在来源图上拖出矩形 → 预览裁剪结果 → 老师确认才生成题图。
// 选区快照默认「没有裁剪框」，必须由老师框出图形部分，避免把整页题干文字当成题图。
import { useEffect, useMemo, useRef, useState } from 'react';
import { cropCanvas } from './figureAssets';

export type Crop = [number, number, number, number];

interface Props {
  source: HTMLCanvasElement;
  /** true：必须先框选（来源是整片板书时）；false：默认整张（白板插图） */
  requireCrop: boolean;
  title: string;
  hint: string;
  onConfirm: (crop: Crop, cropped: HTMLCanvasElement) => void | Promise<void>;
  onCancel: () => void;
  busy?: boolean;
}

const MIN_SIDE = 16;
/** 框选面积超过来源的这个比例时提醒：很可能把题干文字也框进来了 */
export const WHOLE_AREA_RATIO = 0.8;

export function cropAreaRatio(crop: Crop, w: number, h: number) {
  return (crop[2] * crop[3]) / Math.max(1, w * h);
}

export function FigureCropper({ source, requireCrop, title, hint, onConfirm, onCancel, busy }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [crop, setCrop] = useState<Crop | null>(requireCrop ? null : [0, 0, source.width, source.height]);
  const [draft, setDraft] = useState<Crop | null>(null);
  const [ackWhole, setAckWhole] = useState(false);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.width = source.width;
    c.height = source.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(source, 0, 0);
    const r = draft ?? crop;
    if (r) {
      ctx.save();
      ctx.fillStyle = 'rgba(20,24,32,0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, c.width, c.height);
      ctx.rect(r[0], r[1], r[2], r[3]);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#2b59c3';
      ctx.lineWidth = Math.max(2, c.width / 400);
      ctx.setLineDash([8, 5]);
      ctx.strokeRect(r[0], r[1], r[2], r[3]);
      ctx.restore();
    }
  }, [source, crop, draft]);

  const toPx = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(source.width, ((e.clientX - r.left) / r.width) * source.width)),
      y: Math.max(0, Math.min(source.height, ((e.clientY - r.top) / r.height) * source.height)),
    };
  };
  const rectOf = (a: { x: number; y: number }, b: { x: number; y: number }): Crop => [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)];

  const preview = useMemo(() => (crop && crop[2] >= MIN_SIDE && crop[3] >= MIN_SIDE ? cropCanvas(source, crop) : null), [source, crop]);
  const previewRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = previewRef.current;
    if (!c || !preview) return;
    c.width = preview.width;
    c.height = preview.height;
    c.getContext('2d')!.drawImage(preview, 0, 0);
  }, [preview]);

  const ratio = crop ? cropAreaRatio(crop, source.width, source.height) : 0;
  const nearlyWhole = requireCrop && ratio >= WHOLE_AREA_RATIO;
  useEffect(() => setAckWhole(false), [crop]);
  const canConfirm = !!preview && !busy && (!nearlyWhole || ackWhole);

  return (
    <div className="fig-crop">
      <div className="sec-head">
        <h3>{title}</h3>
      </div>
      <p className="muted small">{hint}</p>
      <canvas
        ref={ref}
        className="fig-crop-canvas"
        onPointerDown={(e) => {
          if (busy) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = toPx(e);
          start.current = { ...p, id: e.pointerId };
          setDraft([p.x, p.y, 0, 0]);
        }}
        onPointerMove={(e) => {
          if (!start.current || start.current.id !== e.pointerId) return;
          setDraft(rectOf(start.current, toPx(e)));
        }}
        onPointerUp={(e) => {
          if (!start.current || start.current.id !== e.pointerId) return;
          const r = rectOf(start.current, toPx(e));
          start.current = null;
          setDraft(null);
          if (r[2] >= MIN_SIDE && r[3] >= MIN_SIDE) setCrop(r.map(Math.round) as Crop);
        }}
        onPointerCancel={() => {
          start.current = null;
          setDraft(null);
        }}
      />
      <div className="row-between small">
        <span className="muted">{crop ? `裁剪 ${Math.round(crop[2])}×${Math.round(crop[3])} 像素` : '在上图中拖出一个矩形，只框住图形部分'}</span>
        <span>
          <button className="link-btn" disabled={busy} onClick={() => setCrop([0, 0, source.width, source.height])}>
            用整张
          </button>
          {crop && (
            <button className="link-btn" disabled={busy} onClick={() => setCrop(requireCrop ? null : [0, 0, source.width, source.height])}>
              重置
            </button>
          )}
        </span>
      </div>
      {preview ? (
        <div className="fig-crop-preview">
          <span className="muted small">预览（将挂到题卡上的题图）</span>
          <canvas ref={previewRef} />
        </div>
      ) : null}
      {nearlyWhole && (
        <label className="notice warn small">
          <input type="checkbox" checked={ackWhole} onChange={(e) => setAckWhole(e.target.checked)} /> 裁剪框几乎是整个选区，可能把题干文字也当成了图。我确认这就是题图。
        </label>
      )}
      <div className="actions">
        <button className="btn-primary btn-sm" disabled={!canConfirm} onClick={() => crop && preview && void onConfirm(crop, preview)}>
          {busy ? <span className="spinner" /> : null} 确认挂图
        </button>
        <button className="btn-ghost btn-sm" disabled={busy} onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}
