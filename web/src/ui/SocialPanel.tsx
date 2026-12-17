import { ExternalLink } from '../ui/ExternalLink';
import { useEffect, useState } from 'react';
import { getDesktopBridge, type DesktopUpdateState } from '../harness/desktopBridge';
import xhsQr from '../assets/social/xhs.jpg';
import gzhQr from '../assets/social/gzh.jpg';
import wxQr from '../assets/social/wx.jpg';

const X_URL = 'https://x.com/akokoi1';
const SITE_URL = 'https://weduboard.com';
const GITHUB_URL = 'https://github.com/wy51ai/weduboard';
const ATOMGIT_URL = 'https://gitcode.com/wy51ai/weduboard';
const CONTACT_EMAIL = 'jojo59787231@gmail.com';
const APP_VERSION = __APP_VERSION__;

interface SocialAccount {
  id: string;
  name: string;
  image: string;
  alt: string;
  description: string;
}

const QR_ACCOUNTS: SocialAccount[] = [
  {
    id: 'xhs',
    name: '小红书',
    image: xhsQr,
    alt: '小红书账号二维码',
    description: '扫码关注 · 点击查看大图',
  },
  {
    id: 'gzh',
    name: '微信公众号',
    image: gzhQr,
    alt: '微信公众号二维码',
    description: '扫码关注 · 点击查看大图',
  },
  {
    id: 'wx',
    name: '加微信',
    image: wxQr,
    alt: '微信好友二维码',
    description: '扫码加好友，加入教学AI交流群',
  },
];

interface Props {
  notify: (msg: string, kind?: 'info' | 'error') => void;
}

export function SocialPanel({ notify }: Props) {
  const [zoomed, setZoomed] = useState<SocialAccount | null>(null);
  const desktopBridge = getDesktopBridge();
  const [upd, setUpd] = useState<DesktopUpdateState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!desktopBridge?.getUpdateState) return;
    void desktopBridge.getUpdateState().then(setUpd).catch(() => undefined);
    return desktopBridge.onUpdateStatus?.((next) => setUpd(next));
  }, [desktopBridge]);

  useEffect(() => {
    if (!zoomed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setZoomed(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [zoomed]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`已复制${label}：${text}`);
    } catch {
      notify(`${label}：${text}`);
    }
  };

  const handleCheckUpdate = async () => {
    if (!desktopBridge?.checkForUpdate) return;
    setBusy(true);
    try {
      const next = await desktopBridge.checkForUpdate();
      setUpd(next);
      if (next.error) notify(next.message || next.error, 'error');
      else if (next.message) notify(next.message);
    } catch (e) {
      notify(`检查更新失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadUpdate = async () => {
    if (!desktopBridge?.downloadUpdate) return;
    setBusy(true);
    try {
      const next = await desktopBridge.downloadUpdate();
      setUpd(next);
      if (next.error) notify(next.message || next.error, 'error');
      else if (next.updateReady) notify('新版本已准备就绪，点击「立即重启并更新」即可生效');
    } catch (e) {
      notify(`下载更新失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyUpdate = async () => {
    if (!desktopBridge?.applyUpdate) return;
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

  const isDownloading = Boolean(
    upd &&
      ['downloading', 'download-starting', 'fetching-patch', 'downloading-patch', 'downloading-full-bundle', 'download-progress', 'applying-patch', 'decompressing', 'extracting'].includes(
        upd.status,
      ),
  );

  return (
    <div className="social-panel">
      <section className="harness-card social-hero">
        <div className="social-hero-copy">
          <span className="social-eyebrow">STAY CONNECTED</span>
          <h4>关注我</h4>
          <p>欢迎交流教学工具、AI 教研工作流与创作想法。</p>
        </div>
        <div className="social-hero-actions">
          <ExternalLink className="social-x-card" href={X_URL}>
            <span className="social-x-mark" aria-hidden="true">
              𝕏
            </span>
            <span className="social-x-meta">
              <strong>X · WY</strong>
              <small>@akokoi1</small>
            </span>
            <span className="social-x-arrow" aria-hidden="true">
              ↗
            </span>
          </ExternalLink>
        </div>
      </section>

      <section className="social-qr-grid" aria-label="社交媒体二维码">
        {QR_ACCOUNTS.map((account) => (
          <figure className="harness-card social-qr-card" key={account.id}>
            <button
              type="button"
              className="social-qr-btn"
              onClick={() => setZoomed(account)}
              aria-label={`${account.alt}，点击查看大图`}
            >
              <img src={account.image} alt={account.alt} width={180} height={180} loading="lazy" />
            </button>
            <figcaption>
              <h5>{account.name}</h5>
              <p>{account.description}</p>
            </figcaption>
          </figure>
        ))}
      </section>

      <section className="harness-card social-update-card">
        <div className="social-update-info">
          <div className="social-update-title">
            <strong>版本与更新</strong>
            <span className="social-ver-pill">v{upd?.currentVersion || APP_VERSION}</span>
            {upd?.updateAvailable && upd.latestVersion && (
              <span className="social-ver-new">新版本 v{upd.latestVersion}</span>
            )}
          </div>
          <p>
            {desktopBridge
              ? upd?.message || '桌面端支持应用内增量热更新（自动差分补丁），更新不改动本机板书与题库数据。'
              : '当前为浏览器运行模式；如需应用内增量热更新与双屏投屏，可前往官网下载桌面客户端。'}
          </p>
          {isDownloading && (
            <div className="social-update-loading" role="status" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>正在下载并准备新版本，请稍候…</span>
            </div>
          )}
        </div>
        <div className="social-update-actions">
          {desktopBridge ? (
            upd?.updateReady ? (
              <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void handleApplyUpdate()}>
                立即重启并更新
              </button>
            ) : upd?.updateAvailable ? (
              <button
                type="button"
                className="btn-primary btn-sm"
                disabled={busy || isDownloading}
                onClick={() => void handleDownloadUpdate()}
              >
                {isDownloading ? (
                  <>
                    <span className="spinner is-light" aria-hidden="true" />
                    <span>正在下载…</span>
                  </>
                ) : (
                  '下载增量更新'
                )}
              </button>
            ) : (
              <button
                type="button"
                className="btn-plain btn-sm"
                disabled={busy || upd?.status === 'checking'}
                onClick={() => void handleCheckUpdate()}
              >
                {upd?.status === 'checking' ? '检查中…' : '检查更新'}
              </button>
            )
          ) : (
            <ExternalLink className="btn-plain btn-sm" href={SITE_URL}>
              前往官网下载 ↗
            </ExternalLink>
          )}
        </div>
      </section>

      <section className="harness-card social-about-foot">
        <div className="social-about-info">
          <strong>WeduBoard · 写写画画就能出题的教师白板</strong>
          <p>
            开源协议：GNU AGPL-3.0 + 商业双许可。个人学习与遵守 AGPL-3.0 的非营利教学可免费使用；闭源商用、教培机构定制或 SaaS 托管请联系获取商业授权。
          </p>
          <div className="social-repo-links">
            <ExternalLink href={SITE_URL}>官网 weduboard.com ↗</ExternalLink>
            <ExternalLink href={GITHUB_URL}>GitHub ↗</ExternalLink>
            <ExternalLink href={ATOMGIT_URL}>AtomGit ↗</ExternalLink>
          </div>
        </div>
        <div className="social-about-contact">
          <span className="social-email-pill">{CONTACT_EMAIL}</span>
          <button
            type="button"
            className="btn-plain btn-sm"
            onClick={() => void copyText(CONTACT_EMAIL, '联系邮箱')}
          >
            复制邮箱
          </button>
        </div>
      </section>

      {zoomed && (
        <div
          className="social-zoom-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={zoomed.alt}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setZoomed(null);
          }}
        >
          <div className="social-zoom-card">
            <img src={zoomed.image} alt={zoomed.alt} />
            <div className="social-zoom-meta">
              <strong>{zoomed.name}</strong>
              <p>{zoomed.description}</p>
            </div>
            <button type="button" className="btn-plain btn-sm" onClick={() => setZoomed(null)}>
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
