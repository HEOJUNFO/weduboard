import katex from 'katex';
// 化学：\ce{…}（mhchem）——化学式上下标、电荷、状态符号、箭头上的反应条件；题卡、检查器、PDF 都经过这里
import 'katex/contrib/mhchem';

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * 把含 $...$ / $$...$$ 的文本渲染为安全 HTML：普通文本全部转义，公式交给 KaTeX（trust: false）。
 * 模型输出视为不可信数据，绝不直接插入 HTML。
 */
export function renderMathHtml(text: string, formatText?: (escaped: string) => string): string {
  const plain = (s: string) => {
    const escaped = esc(s);
    return (formatText ? formatText(escaped) : escaped).replace(/\n/g, '<br/>');
  };
  const out: string[] = [];
  const re = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push(plain(text.slice(last, m.index)));
    const tex = m[1] ?? m[2];
    try {
      out.push(katex.renderToString(tex, { displayMode: !!m[1], throwOnError: false, trust: false, strict: 'ignore', output: 'html' }));
    } catch {
      out.push(esc(m[0]));
    }
    last = m.index + m[0].length;
  }
  out.push(plain(text.slice(last)));
  return out.join('');
}
