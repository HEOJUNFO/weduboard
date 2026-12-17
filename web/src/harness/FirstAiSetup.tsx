import { useRef, useState } from 'react';
import setupMp4 from '../assets/deepseek-setup.mp4';
import setupWebm from '../assets/deepseek-setup.webm';
import { Icon } from '../ui/icons';
import { ExternalLink } from '../ui/ExternalLink';
export function setupError(message: string): string {
  if (/balance|欠费|余额|402/i.test(message))
    return '余额不足。请回到第 1 步查看 DeepSeek 账户余额，按需充值后重试。';
  if (/401|invalid.api.key|authentication/i.test(message))
    return '密钥无效。请回到第 2 步，重新创建并复制完整的 DeepSeek API Key。';
  if (/403|404|permission|access.denied/i.test(message))
    return '暂时无法使用 DeepSeek Flash，请登录 DeepSeek 开放平台确认账号和密钥状态。';
  if (/429|rate.limit/i.test(message)) return '请求过于频繁，请稍等片刻再试。';
  if (/timeout|timed out|fetch failed|network/i.test(message)) return '连接超时或网络不可用，请检查网络后重试。';
  return '暂时无法连接。请检查DeepSeek 服务状态和密钥，或稍后重试。';
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  error?: string;
}

function SetupVideo() {
  const video = useRef<HTMLVideoElement>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);

  function toggle() {
    const player = video.current!;
    if (open) player.pause();
    else void player.play().catch(() => { /* 系统限制自动播放时仍可用原生控件播放 */ });
    setOpen(!open);
  }

  return (
    <div className="ai-setup-video">
      <button type="button" onClick={toggle} aria-expanded={open} aria-controls="deepseek-video">
        <Icon name={open ? 'close' : 'play'} size={16} />
        {open ? '收起操作视频' : '看视频学配置 DeepSeek'}
        <span>约 18 秒</span>
      </button>
      <div id="deepseek-video" hidden={!open}>
        <video ref={video} controls playsInline preload="none" aria-label="创建、复制并在白板中配置 DeepSeek API Key"
          onKeyDown={e => e.stopPropagation()} onError={() => setFailed(true)} hidden={failed}>
          <source src={setupMp4} type="video/mp4" />
          <source src={setupWebm} type="video/webm" />
        </video>
        {failed && <p role="alert">视频暂时无法播放，请按下方三步完成配置。</p>}
      </div>
    </div>
  );
}

export function FirstAiSetup({ value, onChange, busy, error }: Props) {
  return (
    <div className="prov-modal-body ai-setup">
      <SetupVideo />
      <ol>
        <li>
          <strong>登录 DeepSeek 开放平台，查看余额</strong>
          <p>注册或登录后，查看账户余额。有可用余额就直接去第 2 步。余额不足时，点击「充值」，按需选择金额并完成支付。</p>
          <ExternalLink href="https://platform.deepseek.com/">查看余额或充值 ↗</ExternalLink>
          <p className="prov-preset-hint">DeepSeek 按使用量扣费，连接测试也会消耗少量余额。首次使用建议先小额充值。 <ExternalLink href="https://api-docs.deepseek.com/zh-cn/quick_start/pricing/">查看官方价格 ↗</ExternalLink></p>
        </li>
        <li>
          <strong>创建并复制密钥（API Key）</strong>
          <p>点击「创建 API Key」，名称可填「教学白板」。创建后立即复制完整密钥，关闭窗口后可能无法再查看。</p>
          <ExternalLink href="https://platform.deepseek.com/api_keys">去 DeepSeek 创建密钥 ↗</ExternalLink>
        </li>
        <li>
          <label className="harness-field">
            <strong>回到白板，粘贴密钥</strong>
            <input className="ui-input" type="password" autoComplete="off" spellCheck={false}
              placeholder="粘贴完整的 API Key，请勿输入登录密码" value={value} disabled={busy}
              onChange={(event) => onChange(event.target.value)} />
          </label>
          <p>密钥会加密保存，请勿分享。测试会向 DeepSeek 发送一条简短消息，不会上传板书。</p>
          {error && <div role="alert" className="harness-probe is-err">{error}</div>}
        </li>
      </ol>
    </div>
  );
}
