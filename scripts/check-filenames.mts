// 文件名大小写冲突检查：macOS / Windows 默认大小写不敏感，两个只差大小写的文件会互相覆盖或被错误解析
// （例：ui/contextMenu.ts 与 ui/ContextMenu.tsx —— 无扩展名导入 './ContextMenu' 在 macOS 上解析到了另一个文件）。
// 规则：仓库内（不含 node_modules / dist / .git / data）
//   1. 任意两条路径只差大小写 → 失败；
//   2. 源码文件去掉扩展名（.ts .tsx .js .jsx .mjs .mts .cjs .cts）后只差大小写 → 失败（无扩展名导入会撞上）。
// 用法：npm run check:filenames
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '.git', 'data', '.vite', 'build']);
const SRC_EXT = /\.(tsx?|jsx?|mjs|mts|cjs|cts)$/i;

export function findCaseCollisions(paths: string[]): string[][] {
  const groups = new Map<string, Set<string>>();
  const add = (key: string, p: string) => {
    const s = groups.get(key) ?? new Set<string>();
    s.add(p);
    groups.set(key, s);
  };
  for (const p of paths) {
    add('path:' + p.toLowerCase(), p);
    if (SRC_EXT.test(p)) add('stem:' + p.replace(SRC_EXT, '').toLowerCase(), p);
  }
  const out: string[][] = [];
  for (const s of groups.values()) {
    const list = [...s];
    // 同一个文件的不同扩展名（a.ts / a.tsx）只差扩展名、不差大小写：也算冲突（无扩展名导入不确定）
    if (list.length > 1) out.push(list.sort());
  }
  // 去重（同一组可能同时以 path 与 stem 命中）
  const seen = new Set<string>();
  return out.filter((g) => {
    const k = g.join('|');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function walk(dir: string, acc: string[]) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(relative(root, p).split('\\').join('/'));
  }
}

// 先自检规则本身
const selfTest = findCaseCollisions(['web/src/ui/contextMenu.ts', 'web/src/ui/ContextMenu.tsx', 'web/src/ui/menuItems.ts', 'README.md', 'docs/readme.md', 'a/B.css', 'a/b.css']);
const flat = selfTest.map((g) => g.join(' & '));
if (!flat.includes('web/src/ui/ContextMenu.tsx & web/src/ui/contextMenu.ts') || !flat.includes('a/B.css & a/b.css') || flat.some((x) => x.includes('menuItems') || x.includes('README')))
  throw new Error(`规则自检失败：${JSON.stringify(flat)}`);

const files: string[] = [];
walk(root, files);
const hits = findCaseCollisions(files);
if (hits.length) {
  console.error('✘ 发现只差大小写（或源码只差大小写/扩展名）的文件，在 macOS / Windows 上会冲突：');
  for (const g of hits) console.error('   ' + g.join('  ⟷  '));
  process.exit(1);
}
console.log(`✔ 文件名大小写检查：${files.length} 个文件，无只差大小写的冲突`);

// 原生下拉 / 建议列表一律改用 ui/controls.tsx 的 Select / ComboInput（外观统一、键盘可用）。
// JSX 里出现 <select 或 <datalist 即失败（注释与字符串里的说明文字不算：只看以 < 开头、后跟空白/>/换行 的标签）。
{
  const { readFileSync } = await import('node:fs');
  const bad: string[] = [];
  for (const f of files.filter((p) => p.startsWith('web/src/') && /\.(tsx|jsx)$/.test(p))) {
    const lines = readFileSync(join(root, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '');
      if (/<(select|datalist)(\s|>|$)/.test(code)) bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
  }
  // 规则自检
  if (!/<(select|datalist)(\s|>|$)/.test('<select value={x}>') || /<(select|datalist)(\s|>|$)/.test('<SelectField />')) throw new Error('原生 select 规则自检失败');
  if (bad.length) {
    console.error('✘ 仍有原生 <select> / <datalist>（请改用 ui/controls.tsx 的 Select / ComboInput）：');
    for (const b of bad) console.error('   ' + b);
    process.exit(1);
  }
  console.log('✔ web/src 中没有原生 <select> / <datalist>');
}
