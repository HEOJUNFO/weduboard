// 选项卡与描边的静态检查（无浏览器）：
// 1. 不许再出现「左侧色条」：border-left / border-inline-start 2px 及以上、border-left-color、
//    （细于 2px 的分隔线、树形连接线不算）向左的内阴影（inset Npx 0 0）、贴左边的细长伪元素、TSX 里的 borderLeft。1px 的分隔线（面板之间）不算。
// 2. 所有分段控件 / 选项卡都经过 ui/Segmented.tsx 的 SegGroup（滑动指示块、键盘、减少动态效果），
//    不许在别处直接写 className="seg …"、role="tablist" 或 *-tabs 容器。
// 3. 指示块的实现要点：测量选中按钮、监听尺寸与选项变化、约 220 ms 的过渡、减少动态效果时不动、只在键盘操作时显示焦点描边。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const walk = (dir: string): string[] =>
  readdirSync(join(root, dir)).flatMap((f) => {
    const p = `${dir}/${f}`;
    return statSync(join(root, p)).isDirectory() ? walk(p) : [p];
  });
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const files = walk('web/src');
const css = files.filter((f) => f.endsWith('.css'));
const tsx = files.filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'));
let n = 0;
const ok = (m: string) => {
  n++;
  console.log(`  ✓ ${m}`);
};

// ---------------- 1. 左侧色条 ----------------
/** 返回一段 CSS 里「左侧色条」的问题（导出给自检用） */
function stripeIssues(text: string): string[] {
  const out: string[] = [];
  const rules = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  for (const [, selRaw, body] of rules) {
    const sel = selRaw.trim().split('\n').pop()!.trim();
    const bl = body.match(/border-(?:left|inline-start)\s*:\s*([\d.]+)px/);
    if (bl && Number(bl[1]) >= 2) out.push(`${sel}：border-left ${bl[1]}px`);
    if (/border-(?:left|inline-start)-(?:color|width)\s*:/.test(body)) out.push(`${sel}：border-left-color / width`);
    for (const m of body.matchAll(/inset\s+([\d.]+)px\s+0(?:px)?\s+0(?:px)?(?:\s|,|;|$)/g)) if (Number(m[1]) >= 2) out.push(`${sel}：inset ${m[1]}px 0 0（左侧内阴影色条）`);
    if (/::?(before|after)/.test(sel) && /(^|;|\s)left\s*:\s*-?\d/.test(body)) {
      const w = body.match(/(^|;|\s)width\s*:\s*([\d.]+)px/);
      const tall = /(^|;|\s)top\s*:[^;]+;[\s\S]*bottom\s*:/.test(body) || /height\s*:\s*100%/.test(body) || /inset\s*:/.test(body);
      if (w && Number(w[2]) <= 5 && tall) out.push(`${sel}：贴左边的细长伪元素`);
    }
  }
  return out;
}
// 自检：检测器能认出各种写法，也不误伤 1px 分隔线和圆点
assert.equal(stripeIssues('.a.is-on { box-shadow: inset 3px 0 0 var(--accent); }').length, 1);
assert.equal(stripeIssues('.a { border-left: 4px solid #d9a400; }').length, 1);
assert.equal(stripeIssues('.a.is-done { border-left-color: var(--ok); }').length, 1);
assert.equal(stripeIssues('.a::before { content: ""; position: absolute; left: -14px; top: 8px; bottom: 8px; width: 3px; }').length, 1);
assert.equal(stripeIssues('.a { box-shadow: 0 1px 2px rgba(0,0,0,.1), inset 0 0 0 1px #ccc; border-left: 1px solid var(--line); }').length, 0);
assert.equal(stripeIssues('.dot::before { position: absolute; left: 2px; top: 0.6em; width: 6px; height: 6px; }').length, 0);
const hits = css.flatMap((f) => stripeIssues(read(f)).map((x) => `${f} ${x}`));
for (const f of tsx) if (/borderLeft\s*:/.test(read(f))) hits.push(`${f}：内联 borderLeft`);
assert.deepEqual(hits, [], `出现了左侧色条样式：\n${hits.join('\n')}`);
ok(`没有左侧色条（${css.length} 个样式文件、${tsx.length} 个脚本文件）`);

// ---------------- 2. 分段控件都经过 SegGroup ----------------
const bypass: string[] = [];
let uses = 0;
for (const f of tsx) {
  if (f.endsWith('ui/Segmented.tsx')) continue;
  const src = read(f);
  uses += (src.match(/<SegGroup\b/g) ?? []).length;
  src.split('\n').forEach((line, i) => {
    const raw = /<(div|span|nav|ul|section)\b[^>]*className=(?:"[^"]*(?<![\w-])seg(?![\w-])[^"]*"|\{`[^`]*(?<![\w-])seg(?![\w-])[^`]*`\})/.test(line);
    const tablist = /<(div|span|nav|ul|section)\b[^>]*role="tablist"/.test(line);
    const tabs = /<(div|span|nav|ul|section)\b[^>]*className="[^"]*\b[\w-]+-tabs\b/.test(line);
    if (raw || tablist || tabs) bypass.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`);
  });
}
assert.deepEqual(bypass, [], `这些分段控件 / 选项卡没有经过 SegGroup：\n${bypass.join('\n')}`);
assert.ok(uses >= 18, `SegGroup 用到的地方太少（${uses}）`);
const must: [string, RegExp][] = [
  ['web/src/subjects/SubjectField.tsx', /<SegGroup role="radiogroup" aria-label="学科">/],
  ['web/src/ui/Menu.tsx', /<SegGroup role="radiogroup" aria-label="本板书学科">/],
  ['web/src/inspector/QuestionInspector.tsx', /<SegGroup base="insp-tabs" variant="underline" as="div" role="tablist">/],
  ['web/src/exam/Workspace.tsx', /<SegGroup className="ws-tabs" as="div" role="tablist">/],
  ['web/src/ai/TypePicker.tsx', /<SegGroup as="div" multi /],
];
for (const [f, re] of must) assert.match(read(f), re, `${f} 用 SegGroup`);
ok(`分段控件与选项卡都经过 SegGroup（${uses} 处，包括学科、检查器选项卡、组卷选项卡、多选题型）`);

// ---------------- 3. 指示块实现 ----------------
const seg = read('web/src/ui/Segmented.tsx');
for (const re of [/new ResizeObserver/, /new MutationObserver/, /offsetLeft/, /offsetWidth/, /seg-ready/, /'ArrowLeft', 'ArrowRight'/, /'Home'/, /aria-hidden="true"/]) assert.match(seg, re, `SegGroup：${re}`);
const ctl = read('web/src/controls.css');
assert.match(ctl, /--seg-dur: (2[0-5]\d)ms/, '过渡 200–250 ms');
assert.match(ctl, /\.seg-ready > \.seg-thumb \{ transition: transform var\(--seg-dur\)/, '指示块滑动');
assert.match(ctl, /\.has-thumb > button \{[^}]*transition: color var\(--seg-dur\)/, '文字颜色过渡');
assert.match(ctl, /@media \(prefers-reduced-motion: reduce\) \{\s*\.seg-ready > \.seg-thumb[^}]*transition: none/, '减少动态效果时不滑动');
assert.match(ctl, /\.seg button:focus:not\(:focus-visible\) \{ outline: none; \}/);
assert.match(ctl, /html\[data-input='pointer'\] \.seg > button:focus-visible/, '鼠标点击后不出焦点描边');
assert.match(read('web/src/main.tsx'), /installInputModality\(\);/);
assert.match(ctl, /\.tab-panel \{ animation: tab-in/, '选项卡内容淡入');
ok('滑动指示块：测量选中项、监听尺寸与选项变化、约 220 ms、减少动态效果时不动、键盘方向键、只在键盘操作时显示焦点描边');

console.log(`\ncheck:tabs 通过（${n} 组）`);
