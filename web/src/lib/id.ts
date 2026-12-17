// crypto.randomUUID 只在安全上下文（https / localhost）可用；
// 教室一体机常通过局域网 http 访问，因此用 getRandomValues 兜底。
export function uid(prefix = ''): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function' && globalThis.isSecureContext) {
    return prefix + c.randomUUID().replace(/-/g, '').slice(0, 20);
  }
  const bytes = new Uint8Array(10);
  c.getRandomValues(bytes);
  return prefix + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
