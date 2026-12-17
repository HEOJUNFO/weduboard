// 题库文件夹递归扫描、SHA-256 指纹、Markdown 配图去噪与目录元数据自动推断。
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, posix, relative, resolve, sep } from 'node:path';
import type { BankImportFileType, BankImportInferredMeta } from '../storage/repo.js';

const SKIP_DIRS = new Set(['.git', '.svn', 'node_modules', '__MACOSX', '.idea', '.vscode', 'dist', 'build']);
const GENERIC_TAG_NAMES = new Set(['题库', '试卷', '题目', '习题', '讲义', 'images', 'image', 'img', 'assets', 'media', 'attachments', 'figures', 'pic', 'pics']);
const MAX_SCAN_FILES = 2000;
const MAX_SINGLE_FILE_BYTES = 60 * 1024 * 1024; // 60 MB

export function classifyBankImportFile(filename: string): BankImportFileType | null {
  const base = basename(filename);
  if (!base || base.startsWith('.') || base.startsWith('~$')) return null;
  const ext = extname(base).toLowerCase();
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  if (ext === '.txt') return 'text';
  if (ext === '.json') return 'json';
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') return 'image';
  if (ext === '.docx' || ext === '.doc') return 'docx';
  if (ext === '.pdf') return 'pdf';
  return null;
}

export function normalizeRelPath(p: string): string {
  return p.split(sep).join('/').replace(/^\/+/, '');
}

/** 从相对路径（含各级目录与文件名）推断学科、学段与章节标签。 */
export function inferMetaFromRelPath(relPath: string, folderName = ''): BankImportInferredMeta {
  const norm = normalizeRelPath(relPath);
  const fullContext = folderName ? `${folderName}/${norm}` : norm;
  const dirs = norm.split('/').slice(0, -1);

  let subject: string | undefined;
  if (/物理|力学|电学|光学|热学|声现象|运动与力|欧姆定律|浮力|压强/.test(fullContext)) subject = 'physics';
  else if (/化学|酸碱盐|溶液|化学方程|元素周期|有机化学|物质的量/.test(fullContext)) subject = 'chemistry';
  else if (/数学|代数|几何|函数|方程|三角形|勾股|圆锥曲线|微积分|概率/.test(fullContext)) subject = 'math';

  let grade: string | undefined;
  const gradeRules: [RegExp, string][] = [
    [/高三|高考/, '高三'],
    [/高二/, '高二'],
    [/高一/, '高一'],
    [/九年级|九[上下]|初三|中考/, '九年级'],
    [/八年级|八[上下]|初二/, '八年级'],
    [/七年级|七[上下]|初一/, '七年级'],
    [/六年级|小升初/, '六年级'],
    [/五年级/, '五年级'],
    [/高中/, '高中'],
    [/初中/, '初中'],
  ];
  for (const [re, label] of gradeRules) {
    if (re.test(fullContext)) {
      grade = label;
      break;
    }
  }

  const tags: string[] = [];
  const seen = new Set<string>();
  const addTag = (raw: string) => {
    const clean = raw
      .replace(/^\d+[\s._-]+/, '')
      .replace(/[_-]+/g, ' ')
      .trim()
      .slice(0, 20);
    if (!clean) return;
    if (GENERIC_TAG_NAMES.has(clean.toLowerCase())) return;
    if (clean === '数学' || clean === '物理' || clean === '化学' || clean === grade) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    tags.push(clean);
  };

  for (const d of dirs) {
    addTag(d);
    if (tags.length >= 4) break;
  }

  return {
    ...(subject ? { subject } : {}),
    ...(grade ? { grade } : {}),
    tags,
  };
}

export function computeBufferSha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function computeFolderFingerprint(rootPathOrName: string, mode: 'local_dir' | 'browser_upload'): string {
  const key = mode === 'local_dir' ? `dir:${resolve(rootPathOrName)}` : `web:${rootPathOrName.trim().toLowerCase()}`;
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

/** 提取 Markdown 文件中引用的本地相对路径图片，避免这些配图被当作独立试卷图重复 OCR。 */
function collectMarkdownLocalImageRefs(mdAbsPath: string, rootAbs: string): string[] {
  const refs: string[] = [];
  let text = '';
  try {
    text = readFileSync(mdAbsPath, 'utf8');
  } catch {
    return refs;
  }
  const mdDir = dirname(mdAbsPath);
  const patterns = [/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g, /<img\b[^>]*?\bsrc=["']([^"']+)["']/gi];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const rawUrl = m[1].trim();
      if (!rawUrl || /^(?:https?:|data:|blob:)/i.test(rawUrl)) continue;
      let decoded = rawUrl;
      try {
        decoded = decodeURIComponent(rawUrl);
      } catch {
        /* keep raw */
      }
      const cleanPath = decoded.split(/[?#]/)[0];
      const absImg = resolve(mdDir, cleanPath);
      const rel = normalizeRelPath(relative(rootAbs, absImg));
      if (rel && !rel.startsWith('..')) refs.push(rel);
    }
  }
  return refs;
}

export interface ScannedLocalFile {
  absPath: string;
  relPath: string;
  fileType: BankImportFileType;
  fileSize: number;
  mtimeMs: number;
  fileHash: string;
  inferredMeta: BankImportInferredMeta;
}

export interface LocalFolderScanResult {
  rootPath: string;
  folderName: string;
  folderFingerprint: string;
  files: ScannedLocalFile[];
  ignoredCount: number;
  embeddedImageCount: number;
  truncated: boolean;
}

export function scanLocalFolder(rawRootPath: string): LocalFolderScanResult {
  const rootPath = resolve(rawRootPath);
  const st = statSync(rootPath);
  if (!st.isDirectory()) throw new Error('所选路径不是有效文件夹。');
  const folderName = basename(rootPath) || '题库文件夹';
  const folderFingerprint = computeFolderFingerprint(rootPath, 'local_dir');

  const rawFiles: { absPath: string; relPath: string; fileType: BankImportFileType; fileSize: number; mtimeMs: number }[] = [];
  let ignoredCount = 0;
  let truncated = false;

  const walk = (dir: string, depth: number) => {
    if (depth > 12 || truncated) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name.startsWith('~$')) {
        ignoredCount++;
        continue;
      }
      const full = resolve(dir, ent.name);
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) {
          ignoredCount++;
          continue;
        }
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ft = classifyBankImportFile(ent.name);
        if (!ft) {
          ignoredCount++;
          continue;
        }
        let fst;
        try {
          fst = statSync(full);
        } catch {
          ignoredCount++;
          continue;
        }
        if (fst.size <= 0 || fst.size > MAX_SINGLE_FILE_BYTES) {
          ignoredCount++;
          continue;
        }
        if (rawFiles.length >= MAX_SCAN_FILES) {
          truncated = true;
          return;
        }
        rawFiles.push({
          absPath: full,
          relPath: normalizeRelPath(relative(rootPath, full)),
          fileType: ft,
          fileSize: fst.size,
          mtimeMs: Math.round(fst.mtimeMs),
        });
      }
    }
  };

  walk(rootPath, 0);

  // 收集被 Markdown 文件引用的本地配图，排除出独立识图列表
  const referencedImages = new Set<string>();
  for (const f of rawFiles) {
    if (f.fileType === 'markdown') {
      for (const ref of collectMarkdownLocalImageRefs(f.absPath, rootPath)) {
        referencedImages.add(posix.normalize(ref));
      }
    }
  }

  let embeddedImageCount = 0;
  const files: ScannedLocalFile[] = [];
  for (const f of rawFiles) {
    if (f.fileType === 'image' && referencedImages.has(posix.normalize(f.relPath))) {
      embeddedImageCount++;
      continue;
    }
    const buf = readFileSync(f.absPath);
    files.push({
      ...f,
      fileHash: computeBufferSha256(buf),
      inferredMeta: inferMetaFromRelPath(f.relPath, folderName),
    });
  }

  return {
    rootPath,
    folderName,
    folderFingerprint,
    files,
    ignoredCount,
    embeddedImageCount,
    truncated,
  };
}
