// 在 DOM 中显示一张题图（资源来自本机 assets 库，经内存缓存解码，不生成长期 object URL）。
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { assetsVersion, getImageSource, subscribeAssets } from '../images/assets';
import { normalizeFigureScale } from './model';

interface Props {
  assetId: string;
  width: number;
  height: number;
  /** 显示的最大高度（CSS px） */
  maxH?: number;
  /** 题图显示缩放比例（0.4–1.6，默认 1） */
  scale?: number;
  className?: string;
  label?: string;
}

export function FigureImage({ assetId, width, height, maxH = 260, scale, className, label = '题图' }: Props) {
  useSyncExternalStore(subscribeAssets, assetsVersion);
  const ref = useRef<HTMLCanvasElement>(null);
  const st = getImageSource(assetId);
  useEffect(() => {
    const c = ref.current;
    if (!c || st.state !== 'ready' || !st.source) return;
    const sw = (st.source as { width: number }).width || width;
    const sh = (st.source as { height: number }).height || height;
    c.width = sw;
    c.height = sh;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, sw, sh);
    ctx.drawImage(st.source, 0, 0, sw, sh);
  }, [st.state, st.source, width, height]);

  const ratio = width > 0 && height > 0 ? width / height : 4 / 3;
  const s = normalizeFigureScale(scale);
  const scaledMaxH = Math.round(maxH * s);
  const maxWidth = s < 1 ? `min(${Math.round(scaledMaxH * ratio)}px, ${Math.round(s * 100)}%)` : `${Math.round(scaledMaxH * ratio)}px`;

  if (st.state === 'missing' || st.state === 'error')
    return (
      <div className={`figure-box is-missing ${className ?? ''}`} role="img" aria-label={`${label}无法读取`}>
        {label}无法从本机读取{st.state === 'error' ? '（稍后会自动重试）' : '（可能已被清理，请重新挂图）'}
      </div>
    );
  return (
    <div className={`figure-box ${className ?? ''}`} style={{ maxWidth }}>
      {st.state === 'loading' && <span className="muted small">正在读取{label}…</span>}
      <canvas ref={ref} role="img" aria-label={label} style={{ display: st.state === 'ready' ? 'block' : 'none', width: '100%', aspectRatio: String(ratio) }} />
    </div>
  );
}
