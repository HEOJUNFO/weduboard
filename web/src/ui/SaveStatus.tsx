import type { SaveState } from '../persistence/autosave';
import { flush, useSyncStatus } from '../persistence/storage';

function hm(t: number) {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function SaveStatus({ state, online, tutorial }: { state: SaveState; online: boolean; tutorial?: boolean }) {
  const sync = useSyncStatus();
  let text = '';
  let cls = '';
  if (tutorial) {
    return (
      <div className="save-status is-tutorial">
        <span className="dot" />
        演示教程临时白板 · 不会保存；你原来的板书已保存，退出教程后原样恢复
      </div>
    );
  }
  switch (state.kind) {
    case 'loading':
      text = state.message ?? '正在读取板书…';
      break;
    case 'restored':
      text = `已恢复上次板书（${hm(state.at)} 保存）${state.note ? `；${state.note}` : ''}`;
      break;
    case 'fresh':
      text = '新板书 · 自动保存到服务器数据库';
      break;
    case 'dirty':
    case 'saving':
      text = '保存中…';
      break;
    case 'saved':
      text = sync.pending ? `已存入本机 ${hm(state.at)}，等待同步` : `已保存 ${hm(state.at)}`;
      break;
    case 'error':
      text = `保存失败：${state.message}`;
      cls = 'is-error';
      break;
    case 'unavailable':
      text = '临时画布 · 不会自动保存（原数据未读取，保持原样）';
      cls = 'is-error';
      break;
  }
  return (
    <div className={`save-status ${cls}`}>
      <span className="dot" />
      {text}
      {sync.mode === 'offline' && !tutorial && (
        <span className="offline sync-chip" title={sync.message}>
          服务器未连接{sync.pending ? ` · ${sync.pending} 项改动保存在本机，恢复后自动同步` : ' · 正在使用本机缓存'}
          {sync.memoryOnly && sync.pending ? '（本机缓存不可用，请勿关闭页面）' : ''}
        </span>
      )}
      {sync.mode === 'error' && !tutorial && (
        <span className="offline sync-chip is-error" title={sync.message}>
          同步暂停：{sync.message}
          {sync.pending ? `（${sync.pending} 项待同步，已保存在本机）` : ''}
        </span>
      )}
      {sync.mode === 'online' && sync.pending > 0 && !tutorial && (
        <button className="sync-chip is-btn" onClick={() => void flush()}>
          同步中 · {sync.pending} 项
        </button>
      )}
      {!online && <span className="offline">离线 · 白板可正常书写，AI 出题不可用</span>}
    </div>
  );
}
