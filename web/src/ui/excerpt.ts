// 题干摘要（纯函数，check:ux 验证）：按字数截断，但绝不把 $…$ 公式从中间切断（否则 KaTeX 渲染成一串源码）。
// 截断点落在公式里时：公式不长就整段保留，太长就退到公式之前。

export function excerptMath(s: string, n: number, slack = 24): string {
  const t = s.replace(/\s+/g, ' ').trim();
  const chars = Array.from(t);
  if (chars.length <= n) return t;
  // 找出所有 $…$ 区间（按字符下标，跳过 \$ 转义）
  const spans: [number, number][] = [];
  let open = -1;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '$' && chars[i - 1] !== '\\') {
      if (open < 0) open = i;
      else {
        spans.push([open, i]);
        open = -1;
      }
    }
  }
  let cut = n;
  for (const [a, b] of spans) {
    if (cut > a && cut <= b) {
      cut = b + 1 - a <= slack && b + 1 <= n + slack ? b + 1 : a;
      break;
    }
  }
  // 截断点之前有未闭合的 $（原文本身不配对）：退到那个 $ 之前
  if (open >= 0 && open < cut) cut = open;
  const out = chars.slice(0, cut).join('').replace(/[\s，,、；;：:（(]+$/, '');
  return out + '…';
}
