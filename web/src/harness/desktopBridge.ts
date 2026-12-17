// 桌面端原生桥接与双屏课堂实时镜像同步（BroadcastChannel，零外部依赖）。
import { useEffect } from 'react';
import { type Board, store } from '../board/store';

export interface DesktopUpdateState {
  supported: boolean;
  currentVersion: string;
  channel: string;
  baseUrl: string;
  status: string;
  message: string;
  updateAvailable: boolean;
  updateReady: boolean;
  latestVersion: string;
  progress: number | null;
  usedPatchPath: boolean;
  error: string;
  checkedAt: number | null;
}

export interface DesktopBridgeApi {
  isDesktop: boolean;
  platform: string;
  openExternal?: (url: string) => Promise<{ ok: boolean }>;
  toggleProjector?: () => Promise<{ open: boolean; externalDisplay: boolean }>;
  getProjectorState?: () => Promise<{ open: boolean }>;
  quickGrab?: () => Promise<{ ok: boolean; source?: 'clipboard' | 'screen'; message?: string }>;
  pickFolder?: () => Promise<{ ok: boolean; path?: string; canceled?: boolean; message?: string }>;
  onQuickGrabImage?: (cb: (payload: { dataUrl: string; source: 'clipboard' | 'screen' }) => void) => () => void;
  onProjectorChanged?: (cb: (payload: { open: boolean }) => void) => () => void;
  getUpdateState?: () => Promise<DesktopUpdateState>;
  checkForUpdate?: () => Promise<DesktopUpdateState>;
  downloadUpdate?: () => Promise<DesktopUpdateState>;
  applyUpdate?: () => Promise<{ ok: boolean; message?: string }>;
  onUpdateStatus?: (cb: (payload: DesktopUpdateState) => void) => () => void;
  onConfirmExit?: (cb: (payload: { trigger: 'close' | 'quit' }) => void) => () => void;
  respondExitConfirm?: (confirm: boolean) => Promise<{ ok: boolean; exiting?: boolean }>;
}

export function getDesktopBridge(): DesktopBridgeApi | null {
  if (typeof window === 'undefined') return null;
  const api = (window as { weduboardDesktop?: DesktopBridgeApi }).weduboardDesktop;
  return api?.isDesktop ? api : null;
}

export function isProjectorMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('projector') === '1';
  } catch {
    return false;
  }
}

export async function dataUrlToPngFile(dataUrl: string, filename = 'grab.png'): Promise<File> {
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  return new File([blob], filename, { type: blob.type || 'image/png' });
}

/**
 * 主副双屏课堂镜像同步：
 * - 主控屏（isProjector=false）：当板书笔迹、题卡或视口变化时向同源 BroadcastChannel 广播快照；
 * - 投屏副屏（isProjector=true）：实时接收快照并调用 store.load() 镜像渲染（不触发重复写库冲突，且副屏锁定纯净投屏态）。
 */
export function useDualScreenSync(isProjector: boolean) {
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('weduboard:live-sync');

    if (isProjector) {
      ch.postMessage({ type: 'request-initial' });
      ch.onmessage = (ev) => {
        const msg = ev.data as { type?: string; board?: Board } | undefined;
        if (msg?.type === 'board-sync' && msg.board) {
          store.load(msg.board);
        }
      };
      return () => ch.close();
    }

    // 主控窗口：响应副屏初始请求，并在内容/视口变化时节流广播
    let raf = 0;
    const broadcast = () => {
      raf = 0;
      if (store.board.tutorial) return;
      ch.postMessage({ type: 'board-sync', board: store.board });
    };

    ch.onmessage = (ev) => {
      const msg = ev.data as { type?: string } | undefined;
      if (msg?.type === 'request-initial') {
        broadcast();
      }
    };

    const unsub = store.subscribe(() => {
      if (!raf) {
        raf = requestAnimationFrame(broadcast);
      }
    });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      unsub();
      ch.close();
    };
  }, [isProjector]);
}
