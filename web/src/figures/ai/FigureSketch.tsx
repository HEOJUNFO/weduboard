import { useRef, useState, type PointerEvent } from 'react';
import { Icon } from '../../ui/icons';

type Stroke = { x: number; y: number }[];

interface Props {
  engine: 'spec' | 'image';
  disabled: boolean;
  // undefined 表示未启用，空字符串表示已启用但尚未落笔。
  onChange: (image?: string) => void;
}

function draw(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = '#182235';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(stroke[0].x, stroke[0].y);
  for (const point of stroke) ctx.lineTo(point.x, point.y);
  ctx.stroke();
}

export function FigureSketch({ engine, disabled, onChange }: Props) {
  const [enabled, setEnabled] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const active = useRef<{ id: number; stroke: Stroke } | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [redo, setRedo] = useState<Stroke[]>([]);

  // 保留笔迹以便切换模型或暂时关闭草图。只在完成一笔时导出，不读取白板内容。
  function update(next: Stroke[], undone: Stroke[] = []) {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, el.width, el.height);
    for (const stroke of next) draw(ctx, stroke);
    setStrokes(next);
    setRedo(undone);
    onChange(next.length ? el.toDataURL('image/png') : '');
  }

  function point(e: PointerEvent<HTMLCanvasElement>) {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * el.width / rect.width, y: (e.clientY - rect.top) * el.height / rect.height };
  }

  function finish(e: PointerEvent<HTMLCanvasElement>) {
    if (active.current?.id !== e.pointerId) return;
    const { stroke } = active.current;
    active.current = null;
    if (e.type === 'pointerup') stroke.push(point(e));
    update([...strokes, stroke]);
  }

  return (
    <div className="figure-sketch">
      <label>
        <input type="checkbox" checked={enabled} disabled={disabled} onChange={(e) => {
          setEnabled(e.target.checked);
          onChange(e.target.checked ? (strokes.length ? canvas.current!.toDataURL('image/png') : '') : undefined);
        }} />
        <Icon name="pen" size={15} /> 手绘草图
        <span className="muted small">{engine === 'image' ? '作为参考图' : '让 AI 识别并精修'}</span>
      </label>
      <div hidden={!enabled}>
        <div className="figure-sketch-paper">
          <canvas
            ref={canvas} width={1024} height={768} aria-label="手绘草图画布"
            onPointerDown={(e) => {
              if (disabled || e.button !== 0 || active.current || !e.isPrimary) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              const stroke = [point(e)];
              active.current = { id: e.pointerId, stroke };
              draw(e.currentTarget.getContext('2d')!, stroke);
            }}
            onPointerMove={(e) => {
              if (active.current?.id !== e.pointerId) return;
              const { stroke } = active.current;
              stroke.push(point(e));
              draw(e.currentTarget.getContext('2d')!, stroke.slice(-2));
            }}
            onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
          />
          {!strokes.length && <span>用鼠标、手指或手写笔画出大致布局</span>}
        </div>
        <div className="figure-sketch-tools">
          <button type="button" className="link-btn" disabled={disabled || !strokes.length} onClick={() => update(strokes.slice(0, -1), [...redo, strokes[strokes.length - 1]])}>撤销</button>
          <button type="button" className="link-btn" disabled={disabled || !redo.length} onClick={() => update([...strokes, redo[redo.length - 1]], redo.slice(0, -1))}>重做</button>
          <button type="button" className="link-btn" disabled={disabled || !strokes.length} onClick={() => update([], strokes.slice().reverse())}>清空</button>
        </div>
        <p className="muted small">生成时会发送题目和草图，请勿写入个人信息。取消勾选可保留笔迹但不发送。</p>
      </div>
    </div>
  );
}
