// 检查器 ·「出题详情」：完整的发送预览与遮挡、逐区核对识别结果（含补充说明）、全部出题参数、手动描述。
// 这是备课时的深度入口；默认路径在白板上完成（出题浮条 + 画布核对 chip + 草稿题卡）。
import { useState } from 'react';
import { AiNotice, aiAvailability, type HealthState } from '../ai/AiStatus';
import { ConfirmStep } from '../ai/ConfirmStep';
import { ParamsStep } from '../ai/ParamsStep';
import { SnapshotPreview } from '../ai/PreviewStep';
import { friendlyHint } from '../ai/api';
import {
  ackPrivacy,
  cancelSession,
  continueAfterConfirm,
  generateNow,
  manualEntry,
  placeDemo,
  prefs,
  privacyAcked,
  recognizeNow,
  setConfirm,
  setExtra,
  setMasks,
  setParams,
  useGenSession,
  sessionConfirmed,
} from '../ai/genSession';
import { ui } from '../ui/uiStore';
import { Icon } from '../ui/icons';
import { Switch } from '../ui/controls';

const STEPS = [
  { label: '预览', stages: ['previewing'] },
  { label: '识别核对', stages: ['recognizing', 'confirming'] },
  { label: '生成', stages: ['configuring', 'generating'] },
  { label: '草稿审核', stages: ['reviewing'] },
];

export function SessionDetail({ health, online, onRefreshHealth }: { health: HealthState; online: boolean; onRefreshHealth: () => void }) {
  const s = useGenSession();
  const [expanded, setExpanded] = useState(true);
  if (!s || s.origin.kind !== 'board') {
    return (
      <div className="drawer-body">
        <p className="muted">没有进行中的出题。用套索圈选板书，选区下方的出题条就是入口。</p>
      </div>
    );
  }
  const avail = s.tutorial ? { ok: true as const } : aiAvailability(health, online);
  const busy = s.stage === 'recognizing' || s.stage === 'generating';
  const stageForStep = s.stage === 'failed' ? (s.failedAt ?? 'previewing') : s.stage === 'cancelled' ? 'previewing' : s.stage;
  const active = STEPS.findIndex((x) => x.stages.includes(stageForStep));
  const snap = s.origin.snapshot;
  const marks =
    s.confirm && !s.confirm.manual
      ? s.confirm.regions
          .filter((r) => r.low && !r.choice)
          .map((r) => ({ id: r.id, px: snap.regions.find((x) => x.id === r.id)?.px ?? ([0, 0, 0, 0] as [number, number, number, number]) }))
          .filter((m) => m.px[2] > 0)
      : [];
  const acked = privacyAcked();
  const primary = () => {
    if (!acked) ackPrivacy();
    if (s.stage === 'confirming') continueAfterConfirm();
    else if (s.stage === 'previewing' || s.stage === 'cancelled' || (s.stage === 'failed' && !s.confirm)) void recognizeNow();
    else void generateNow();
  };
  const primaryLabel =
    s.stage === 'confirming' ? `确认，出 ${s.params.count} 道` : s.stage === 'previewing' || s.stage === 'cancelled' || (s.stage === 'failed' && !s.confirm) ? '识别并出题' : s.drafts.length ? `再出 ${s.params.count} 道` : `出 ${s.params.count} 道`;

  return (
    <>
      <div className="drawer-body">
        <ol className="steps">
          {STEPS.map((x, i) => (
            <li key={x.label} className={i === active ? 'is-cur' : i < active ? 'is-done' : ''}>
              {x.label}
            </li>
          ))}
        </ol>
        {s.tutorial ? <div className="tutorial-banner">{s.tutorial.banner}</div> : <AiNotice health={health} online={online} onRetry={onRefreshHealth} />}

        <details className="panel-sec drawer-fold" open={s.stage === 'previewing'}>
          <summary>
            <h3>将发送给 AI 的内容</h3>
            <span className="muted small">仅选区 · {snap.regions.length} 个区域{s.masks.length ? ` · ${s.masks.length} 处遮挡` : ''}</span>
          </summary>
          <SnapshotPreview snapshot={snap} masks={s.masks} onMasks={setMasks} editable={!busy} marks={marks} />
          <p className="muted small">只发送上图（选区），不发送整块白板与题卡。请确认不含学生姓名等个人信息；可用「遮挡局部」盖住。</p>
        </details>

        {s.stage === 'previewing' && !s.tutorial && (
          <div className="actions">
            <button className="btn-ghost btn-sm" disabled={!avail.ok} onClick={manualEntry}>
              跳过识别，手动描述
            </button>
          </div>
        )}
        {!s.tutorial && avail.kind === 'config' && s.stage === 'previewing' && (
          <div className="demo-entry">
            <p className="muted small">未配置模型时，可放置内置演示题卡来体验题卡、审核、投屏与导出（显著标注「演示数据」）。</p>
            <button className="btn-plain btn-sm" onClick={placeDemo}>
              放置演示题卡
            </button>
          </div>
        )}
        {s.error && (
          <div className="notice error">
            <b>{s.failedAt === 'recognizing' ? '识别失败' : '出题失败'}</b>
            <p>
              {s.error.message} {friendlyHint(s.error.code)}
            </p>
            {s.failedAt === 'recognizing' && !s.tutorial && (
              <div className="actions">
                <button className="btn-ghost btn-sm" onClick={manualEntry}>
                  改为手动描述
                </button>
              </div>
            )}
          </div>
        )}

        {s.confirm && (
          <ConfirmStep recognition={s.recognition} draft={s.confirm} onDraft={setConfirm} expanded={expanded} onExpanded={setExpanded} onReRecognize={() => void recognizeNow('stop')} canReRecognize={avail.ok && !busy} />
        )}
        {s.confirm && !s.tutorial && (
          <div className="actions">
            <button
              className="btn-plain btn-sm"
              onClick={() => {
                if (s.origin.kind !== 'board') return;
                const c = sessionConfirmed();
                ui.openStudio({ mode: 'source', sourceIds: s.origin.elementIds, ...(c ? { confirmed: c } : {}), subject: s.params.subject, grade: s.params.grade });
              }}
            >
              <Icon name="image" size={14} /> 为原题配图…
            </button>
            <span className="muted small">按确认后的题干画规范的图，放在原题旁边；出题时作为图形条件</span>
          </div>
        )}
        <ParamsStep params={s.params} onParams={setParams} disabled={busy} extra={s.extra} onExtra={setExtra} />
        <Switch size="sm" checked={prefs.reviewRecognition()} onChange={prefs.setReviewRecognition} label="识别后先停下来核对（不自动生成）" />
      </div>
      <footer className="drawer-foot">
        {busy ? (
          <div className="progress">
            <span className="spinner" /> {s.stage === 'recognizing' ? '正在识别板书…' : s.progress || '正在生成…'}
            <button className="btn-ghost btn-sm" onClick={cancelSession}>
              取消
            </button>
          </div>
        ) : (
          <>
            {s.drafts.length > 0 ? (
              <button className="link-btn" onClick={() => ui.open({ kind: 'draft', key: s.drafts[0].key }, true)}>
                {s.drafts.length} 道草稿 · 逐题审核 ▸
              </button>
            ) : (
              <span className="muted small">{acked ? '生成的题会作为草稿出现在选区右侧' : '点右侧按钮即表示已确认不含个人信息'}</span>
            )}
            <button className="btn-primary" disabled={!avail.ok} onClick={primary}>
              <Icon name="spark" size={15} /> {primaryLabel}
            </button>
          </>
        )}
      </footer>
    </>
  );
}
