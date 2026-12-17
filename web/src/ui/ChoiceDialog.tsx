// 通用「多选一」确认对话框：比 window.confirm 能表达更多选项（例如「仍导出并标注缺图 / 排除这些题 / 取消」）。
// 用法：const v = await askChoice({...}); v 为所选 value，取消/关闭为 null。
import { useEffect, useSyncExternalStore } from 'react';

export interface ChoiceOption<V extends string> {
  value: V;
  label: string;
  kind?: 'primary' | 'danger' | 'plain';
}

interface Request {
  title: string;
  message: string;
  list?: string[];
  options: ChoiceOption<string>[];
  resolve: (v: string | null) => void;
}

let current: Request | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function askChoice<V extends string>(req: { title: string; message: string; list?: string[]; options: ChoiceOption<V>[] }): Promise<V | null> {
  // 已有对话框：视为取消旧的
  current?.resolve(null);
  return new Promise((resolve) => {
    current = { ...req, resolve: resolve as (v: string | null) => void };
    emit();
  });
}

/** 替代原生 window.confirm（桌面 WKWebView 中原生 confirm 会静默返回 false）。 */
export async function askConfirm(req: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  const v = await askChoice({
    title: req.title,
    message: req.message,
    options: [{ value: 'ok', label: req.confirmLabel ?? (req.danger ? '确定删除' : '确定'), kind: req.danger ? 'danger' : 'primary' }],
  });
  return v === 'ok';
}

function close(v: string | null) {
  const c = current;
  current = null;
  emit();
  c?.resolve(v);
}

export function ChoiceHost() {
  const req = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      close(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [req]);
  if (!req) return null;
  return (
    <div className="choice-backdrop choice-backdrop--top" role="presentation" onPointerDown={(e) => e.target === e.currentTarget && close(null)}>
      <div className="choice-dialog" role="dialog" aria-modal="true" aria-label={req.title}>
        <h3>{req.title}</h3>
        <p>{req.message}</p>
        {req.list && req.list.length > 0 && (
          <ul className="choice-list">
            {req.list.slice(0, 30).map((s, i) => (
              <li key={i}>{s}</li>
            ))}
            {req.list.length > 30 && <li>……共 {req.list.length} 项</li>}
          </ul>
        )}
        <div className="actions">
          {req.options.map((o) => (
            <button key={o.value} className={o.kind === 'primary' ? 'btn-primary btn-sm' : o.kind === 'danger' ? 'btn-plain btn-sm danger' : 'btn-plain btn-sm'} onClick={() => close(o.value)}>
              {o.label}
            </button>
          ))}
          <button className="btn-ghost btn-sm" onClick={() => close(null)}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
