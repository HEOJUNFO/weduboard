import { useState, type ReactNode } from 'react';
import { getDesktopBridge } from '../harness/desktopBridge';

export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <a
        className={className}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={async (event) => {
          const desktop = getDesktopBridge();
          if (!desktop) return;
          event.preventDefault();
          try {
            const result = await desktop.openExternal?.(href);
            setFailed(!result?.ok);
          } catch {
            setFailed(true);
          }
        }}
      >
        {children}
      </a>
      {failed && (
        <span role="alert">
          浏览器未打开，请复制网址到浏览器中访问
          <input className="ui-input" aria-label="外部网址" readOnly value={href} onFocus={(e) => e.target.select()} />
        </span>
      )}
    </>
  );
}
