import { useCallback, useState } from 'react';

export interface ToastMsg {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

let seq = 0;

export function useToasts() {
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const notify = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    const id = ++seq;
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  return { toasts, notify };
}

export function Toasts({ toasts }: { toasts: ToastMsg[] }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast--${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
