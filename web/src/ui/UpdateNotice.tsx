// 右下角新版本提醒卡片：启动自动检查后若发现新版本，在右下角画布缩放条上方温和提醒。
import { useState } from 'react';
import type { LatestVersionInfo } from '../ai/api';
import { getDesktopBridge, type DesktopUpdateState } from '../harness/desktopBridge';
import { Icon } from './icons';
import { ui } from './uiStore';

interface Props {
  desktopUpdate: DesktopUpdateState | null;
  webUpdate: LatestVersionInfo | null;
  hidden?: boolean;
  notify: (msg: string, kind?: 'info' | 'error') => void;
}

const DOWNLOADING_STATES = new Set([
  'downloading',
  'download-starting',
  'fetching-patch',
  'downloading-patch',
  'downloading-full-bundle',
  'download-progress',
  'applying-patch',
  'decompressing',
  'extracting',
]);

export function UpdateNotice({ desktopUpdate, webUpdate, hidden, notify }: Props) {
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (hidden) return null;

  const desktopBridge = getDesktopBridge();
  const hasDesktopUpdate = Boolean(desktopUpdate && (desktopUpdate.updateAvailable || desktopUpdate.updateReady));
  const hasWebUpdate = Boolean(!hasDesktopUpdate && webUpdate?.updateAvailable && webUpdate.latestVersion);
  if (!hasDesktopUpdate && !hasWebUpdate) return null;

  const latestVersion = (hasDesktopUpdate ? desktopUpdate?.latestVersion : webUpdate?.latestVersion) || '';
  const currentVersion = (hasDesktopUpdate ? desktopUpdate?.currentVersion : webUpdate?.currentVersion) || __APP_VERSION__;
  const updateKey = `${latestVersion}:${desktopUpdate?.updateReady ? 'ready' : 'avail'}`;
  if (dismissedVersion === updateKey) return null;

  const isDownloading = Boolean(desktopUpdate && DOWNLOADING_STATES.has(desktopUpdate.status));
  const isReady = Boolean(desktopUpdate?.updateReady);
  const canInAppUpdate = Boolean(desktopBridge && desktopUpdate?.supported);

  const handleDownload = async () => {
    if (!desktopBridge?.downloadUpdate || busy) return;
    setBusy(true);
    try {
      const next = await desktopBridge.downloadUpdate();
      if (next.error) notify(next.message || next.error, 'error');
      else if (next.updateReady) notify('新版本已下载完成，点击「立即重启并更新」即可生效');
    } catch (e) {
      notify(`下载更新失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    if (!desktopBridge?.applyUpdate || busy) return;
    setBusy(true);
    try {
      const res = await desktopBridge.applyUpdate();
      if (!res.ok && res.message) notify(res.message, 'error');
    } catch (e) {
      notify(`应用更新失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const desc = isReady
    ? '新版本已下载完成，重启应用即可生效'
    : isDownloading
      ? desktopUpdate?.message || '正在下载增量更新…'
      : canInAppUpdate
        ? `当前 v${currentVersion} · 支持应用内增量热更新`
        : `当前 v${currentVersion} · 可前往官网下载最新安装包`;

  return (
    <aside className="update-corner-card" role="status" aria-live="polite" aria-label="发现新版本">
      <div className="update-corner-head">
        <span className="update-corner-dot" aria-hidden="true" />
        <strong>{isReady ? `新版本 v${latestVersion} 已就绪` : `发现新版本 v${latestVersion}`}</strong>
        <button
          type="button"
          className="icon-btn update-corner-close"
          aria-label="暂时关闭更新提醒"
          title="稍后再说"
          onClick={() => setDismissedVersion(updateKey)}
        >
          <Icon name="close" size={13} />
        </button>
      </div>
      <p className="update-corner-desc">{desc}</p>
      {isDownloading && (
        <div className="social-update-loading" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span>正在下载并校验更新，请稍候…</span>
        </div>
      )}
      <div className="update-corner-actions">
        {canInAppUpdate ? (
          isReady ? (
            <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void handleApply()}>
              立即重启并更新
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={busy || isDownloading}
                onClick={() => void handleDownload()}
              >
                {isDownloading ? (
                  <>
                    <span className="spinner is-light" aria-hidden="true" />
                    <span>下载中…</span>
                  </>
                ) : (
                  '立即更新'
                )}
              </button>
              <button type="button" className="btn-plain btn-sm" onClick={() => ui.openSettings('about')}>
                查看详情
              </button>
            </>
          )
        ) : (
          <button type="button" className="btn-primary btn-sm" onClick={() => ui.openSettings('about')}>
            前往更新
          </button>
        )}
      </div>
    </aside>
  );
}
