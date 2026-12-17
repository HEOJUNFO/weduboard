// Markdown / TXT 解析：本地配图提取与锚点替换、智能按题边界分块（不把单道题拦腰截断）。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Repo } from '../../storage/repo.js';
import { saveImportedFigureAsset, type ImportedFigureRef } from '../imageUtils.js';

export interface ParsedTextDocument {
  chunks: string[];
  figures: Map<string, ImportedFigureRef>;
}

/**
 * 解析 Markdown / TXT 文本：
 * - 若提供了 baseDir（或 uploadedAssets），把本地图片 `![](...)` / `<img src="...">` 落盘到 assets 表并替换为 `[图:fig_N]`；
 * - 按题号 / 分隔线 / 标题 / 段落边界分块，每块约 maxChars 字符。
 */
export function parseTextDocument(
  rawText: string,
  opts: {
    repo: Repo;
    baseDir?: string;
    uploadedAssets?: Map<string, Uint8Array>;
    maxChunkChars?: number;
  },
): ParsedTextDocument {
  const figures = new Map<string, ImportedFigureRef>();
  let figSeq = 0;

  const resolveLocalImage = (rawUrl: string): ImportedFigureRef | null => {
    const trimmed = rawUrl.trim();
    if (!trimmed || /^(?:https?:|data:|blob:)/i.test(trimmed)) return null;
    let decoded = trimmed;
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      /* keep raw */
    }
    const cleanPath = decoded.split(/[?#]/)[0];

    let buf: Uint8Array | null = null;
    if (opts.baseDir) {
      const abs = resolve(opts.baseDir, cleanPath);
      if (existsSync(abs)) {
        try {
          buf = new Uint8Array(readFileSync(abs));
        } catch {
          buf = null;
        }
      }
    }
    if (!buf && opts.uploadedAssets) {
      const normKey = cleanPath.replace(/^\.?\//, '');
      buf = opts.uploadedAssets.get(normKey) ?? opts.uploadedAssets.get(cleanPath) ?? null;
    }
    if (!buf) return null;

    const refKey = `fig_${++figSeq}`;
    const saved = saveImportedFigureAsset(opts.repo, buf, cleanPath, refKey);
    if (!saved) return null;
    figures.set(refKey, saved);
    return saved;
  };

  let text = rawText.replace(/\r\n?/g, '\n');

  // 替换 Markdown 图片语法 ![alt](path)
  text = text.replace(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g, (full, alt: string, url: string) => {
    const saved = resolveLocalImage(url);
    if (!saved) return full;
    const hint = alt.trim() ? ` ${alt.trim().slice(0, 30)}` : '';
    return `\n[图:${saved.refKey}${hint}]\n`;
  });

  // 替换 HTML <img src="path">
  text = text.replace(/<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi, (full, url: string) => {
    const saved = resolveLocalImage(url);
    if (!saved) return full;
    return `\n[图:${saved.refKey}]\n`;
  });

  const chunks = splitTextIntoChunks(text, opts.maxChunkChars ?? 4200);
  return { chunks, figures };
}

/**
 * 智能分块：优先在「分隔线」「一级/二级标题」「题号开头（1. / 第1题 / 一、）」「空行」处切分，
 * 避免将一道题的题干、选项、答案、解析拆到不同分块里。
 */
export function splitTextIntoChunks(raw: string, maxChars = 4200): string[] {
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  if (text.length <= maxChars) return [text];

  const lines = text.split('\n');
  // 识别自然语义分段（每遇到强边界且当前段不为空则开启新段）
  const isStrongBoundary = (line: string, prevBlank: boolean): boolean => {
    const t = line.trim();
    if (!t) return false;
    if (/^---+$|^===+$|^\*\*\*+$/.test(t)) return true;
    if (/^#{1,4}\s+/.test(t)) return true;
    if (/^(?:第?\s*\d{1,3}\s*[题小题]|[一二三四五六七八九十]+[、.．])/.test(t)) return true;
    if (prevBlank && /^\d{1,3}\s*[.、．)）]\s*\S/.test(t)) return true;
    return false;
  };

  const segments: string[] = [];
  let buf: string[] = [];
  let prevBlank = true;
  for (const line of lines) {
    const trimmed = line.trim();
    if (isStrongBoundary(line, prevBlank) && buf.length > 0) {
      const seg = buf.join('\n').trim();
      if (seg) segments.push(seg);
      buf = [];
    }
    if (!/^---+$|^===+$|^\*\*\*+$/.test(trimmed)) {
      buf.push(line);
    }
    prevBlank = trimmed === '';
  }
  const tail = buf.join('\n').trim();
  if (tail) segments.push(tail);

  // 将过长单段进一步按空行或行长切分
  const normalizedSegs: string[] = [];
  for (const seg of segments) {
    if (seg.length <= maxChars) {
      normalizedSegs.push(seg);
      continue;
    }
    const paras = seg.split(/\n{2,}/);
    let cur = '';
    for (const p of paras) {
      if (p.length > maxChars) {
        if (cur) {
          normalizedSegs.push(cur);
          cur = '';
        }
        // 超长无空行段落按行硬切
        let lineAcc = '';
        for (const l of p.split('\n')) {
          if (lineAcc && lineAcc.length + l.length + 1 > maxChars) {
            normalizedSegs.push(lineAcc);
            lineAcc = l;
          } else {
            lineAcc = lineAcc ? `${lineAcc}\n${l}` : l;
          }
        }
        if (lineAcc) normalizedSegs.push(lineAcc);
      } else if (cur && cur.length + p.length + 2 > maxChars) {
        normalizedSegs.push(cur);
        cur = p;
      } else {
        cur = cur ? `${cur}\n\n${p}` : p;
      }
    }
    if (cur) normalizedSegs.push(cur);
  }

  // 合并相邻短段，直到接近 maxChars
  const chunks: string[] = [];
  let acc = '';
  for (const seg of normalizedSegs) {
    if (!acc) {
      acc = seg;
    } else if (acc.length + seg.length + 2 <= maxChars) {
      acc = `${acc}\n\n${seg}`;
    } else {
      chunks.push(acc);
      acc = seg;
    }
  }
  if (acc) chunks.push(acc);
  return chunks;
}

export function readTextFileWithBaseDir(absPath: string, repo: Repo, maxChunkChars = 4200): ParsedTextDocument {
  const raw = readFileSync(absPath, 'utf8');
  return parseTextDocument(raw, { repo, baseDir: dirname(absPath), maxChunkChars });
}
