// 试卷图片 / PDF 页面配图自动裁切与本机 OCR 兜底编排：
// - 多模态 Vision 模型路径：优先按模型返回的 figureBox 批量裁切并落盘题图；若某题标了 needsFigure 但未给坐标，自动用本机版面检测补齐裁图；
// - 纯文本模型（如 DeepSeek）兜底路径：macOS Apple Vision OCR + 非文字配图连通域裁切 → 注入 [图:fig_N] 锚点 → 交由纯文本模型结构化编排并标为待核对。
import type { LlmCtx } from '../llm.js';
import type { Repo } from '../storage/repo.js';
import type { ArrangedQuestionItem, BankAiExtractor } from './aiArrange.js';
import {
  cropImageRegions,
  normalizeFigureBox,
  saveImportedFigureAsset,
  type ImportedFigureRef,
  type NormalizedRect,
} from './imageUtils.js';
import { analyzePageImageLocally, isLocalOcrSupported, type LocalPageAnalysis } from './localOcr.js';
import { splitTextIntoChunks } from './parsers/text.js';

export const IMPORT_FIGURE_WORDS = /如图|图中|下图|上图|见图|图示|如右图|如左图|展开图|图\s*\d|所示的?图/;

export type LocalPageAnalyzer = (imageBuf: Uint8Array, fallbackName?: string) => Promise<LocalPageAnalysis>;

function overlapScore(stem: string, preceding: string): number {
  const cleanStem = stem.replace(/[^\u4e00-\u9fa50-9]/g, '');
  const cleanPre = preceding.replace(/[^\u4e00-\u9fa50-9]/g, '');
  if (!cleanStem || !cleanPre) return 0;
  let score = 0;
  // 2-gram 汉字重合度，对 OCR 轻微错别字鲁棒
  for (let i = 0; i + 2 <= cleanPre.length; i++) {
    const gram = cleanPre.slice(i, i + 2);
    if (cleanStem.includes(gram)) score++;
  }
  return score;
}

/**
 * 将 Vision 模型返回的 figureBox 批量裁切为 PNG 并存入 SQLite assets，同时为未返回坐标但 needsFigure 的题目尝试本机版面检测补图。
 */
export async function attachCroppedFiguresToItems(opts: {
  repo: Repo;
  imageBuf: Uint8Array;
  fallbackName: string;
  items: ArrangedQuestionItem[];
  localAnalyzer?: LocalPageAnalyzer;
}): Promise<{ items: ArrangedQuestionItem[]; figures: Map<string, ImportedFigureRef> }> {
  const figures = new Map<string, ImportedFigureRef>();
  const nextItems = opts.items.map((it) => ({ ...it, checks: [...(it.checks ?? [])] }));
  let seq = 0;

  // 1. 优先裁切 Vision 模型明确给出的 figureBox
  const boxEntries: { itemIdx: number; rect: NormalizedRect }[] = [];
  for (let i = 0; i < nextItems.length; i++) {
    const rect = normalizeFigureBox(nextItems[i].figureBox);
    if (rect) boxEntries.push({ itemIdx: i, rect });
  }
  if (boxEntries.length > 0) {
    const cropped = await cropImageRegions(
      opts.imageBuf,
      boxEntries.map((e) => e.rect),
      opts.fallbackName,
    );
    for (let i = 0; i < boxEntries.length; i++) {
      const c = cropped[i];
      // 若模型给出的 figureBox 裁出几乎纯白空白图（如坐标偏位或轴序写反），自动跳过并交给下方像素版面检测兜底补图
      if (!c || c.inkRatio < 0.004) continue;
      const refKey = `fig_${++seq}`;
      const saved = saveImportedFigureAsset(opts.repo, c.buf, `${opts.fallbackName}_${refKey}.png`, refKey);
      if (!saved) {
        seq--;
        continue;
      }
      figures.set(refKey, saved);
      const target = nextItems[boxEntries[i].itemIdx];
      target.figureRef = refKey;
      target.needsFigure = false;
    }
  }

  // 2. 兜底：若存在仍缺图的 needsFigure 题目，在支持本机版面检测的环境下自动检测并按语境/顺序匹配配图
  const missingIdxs = nextItems
    .map((it, idx) => (!it.figureRef && (it.needsFigure || IMPORT_FIGURE_WORDS.test(it.stem)) ? idx : -1))
    .filter((idx) => idx >= 0);

  if (missingIdxs.length > 0 && (opts.localAnalyzer || isLocalOcrSupported())) {
    try {
      const analyzer = opts.localAnalyzer ?? analyzePageImageLocally;
      const analysis = await analyzer(opts.imageBuf, opts.fallbackName);
      const unused = new Set(analysis.diagrams.map((_, i) => i));

      // 第一轮：按图前文字与题干 2-gram 重合度精准配对
      const assigned = new Map<number, number>();
      for (const itemIdx of missingIdxs) {
        let bestDiag = -1;
        let bestScore = 1; // 至少 2 个 2-gram 重合才算语义命中
        for (const dIdx of unused) {
          const sc = overlapScore(nextItems[itemIdx].stem, analysis.diagrams[dIdx].precedingText);
          if (sc > bestScore) {
            bestScore = sc;
            bestDiag = dIdx;
          }
        }
        if (bestDiag >= 0) {
          assigned.set(itemIdx, bestDiag);
          unused.delete(bestDiag);
        }
      }

      // 第二轮：剩余未匹配的缺图题与剩余配图按阅读顺序依次配对
      const remItems = missingIdxs.filter((idx) => !assigned.has(idx));
      const remDiags = [...unused].sort((a, b) => a - b);
      for (let k = 0; k < Math.min(remItems.length, remDiags.length); k++) {
        assigned.set(remItems[k], remDiags[k]);
      }

      for (const [itemIdx, dIdx] of assigned.entries()) {
        const diag = analysis.diagrams[dIdx];
        const refKey = `fig_${++seq}`;
        const saved = saveImportedFigureAsset(opts.repo, diag.buf, `${opts.fallbackName}_${refKey}.png`, refKey);
        if (!saved) {
          seq--;
          continue;
        }
        figures.set(refKey, saved);
        nextItems[itemIdx].figureRef = refKey;
        nextItems[itemIdx].needsFigure = false;
      }
    } catch {
      /* 本机检测失败不影响已提取的题目文本 */
    }
  }

  return { items: nextItems, figures };
}

/**
 * 纯文本模型（如 DeepSeek）图片兜底入库链路：
 * 本机 OCR + 非文字配图自动裁切落盘 → 生成含 [图:fig_N] 锚点文本 → 纯文本模型结构化编排并标记待核对。
 */
export async function extractImageViaLocalOcr(opts: {
  repo: Repo;
  extractor: BankAiExtractor;
  imageBuf: Uint8Array;
  relPath: string;
  subject: string;
  grade: string;
  difficulty: string;
  knownKnowledgePoints: string[];
  preserveOriginalAnswer: boolean;
  ctx: LlmCtx;
  localAnalyzer?: LocalPageAnalyzer;
  callWithRetry?: <T>(fn: () => Promise<T>) => Promise<T>;
}): Promise<{ items: ArrangedQuestionItem[]; figures: Map<string, ImportedFigureRef> }> {
  const analyzer = opts.localAnalyzer ?? analyzePageImageLocally;
  const analysis = await analyzer(opts.imageBuf, opts.relPath);
  const figures = new Map<string, ImportedFigureRef>();

  for (const d of analysis.diagrams) {
    const saved = saveImportedFigureAsset(opts.repo, d.buf, `${opts.relPath}_${d.refKey}.png`, d.refKey);
    if (saved) figures.set(d.refKey, saved);
  }

  if (!analysis.text.trim()) {
    return { items: [], figures };
  }

  const chunks = splitTextIntoChunks(analysis.text, 4200);
  const runCall = opts.callWithRetry ?? (<T>(fn: () => Promise<T>) => fn());
  const all: ArrangedQuestionItem[] = [];

  for (let c = 0; c < chunks.length; c++) {
    if (opts.ctx.signal.aborted) throw new Error('ABORTED');
    const chunkText = chunks[c];
    const refsInChunk = [...new Set([...chunkText.matchAll(/\[图:(fig_\d+)/g)].map((m) => m[1]).filter((k) => figures.has(k)))];
    const arranged = await runCall(() =>
      opts.extractor.extractFromTextChunk(
        {
          text: chunkText,
          relPath: opts.relPath,
          chunkIndex: c,
          chunkTotal: chunks.length,
          subject: opts.subject,
          grade: opts.grade,
          difficulty: opts.difficulty,
          knownKnowledgePoints: opts.knownKnowledgePoints,
          preserveOriginalAnswer: opts.preserveOriginalAnswer,
          availableFigureRefs: refsInChunk,
          ocrFallback: true,
        },
        opts.ctx,
      ),
    );
    for (const it of arranged) {
      const checks = [...(it.checks ?? [])];
      const ocrNote = '由本机免费 OCR + 纯文本模型整理，请核对数学运算符号（如 ÷、分式）与答案';
      if (!checks.some((ch) => ch.message.includes('本机免费 OCR')) && checks.length < 6) {
        checks.unshift({ kind: 'ambiguous', message: ocrNote });
      }
      all.push({
        ...it,
        // 本机 OCR 兜底的结果默认标为未核对，提醒老师复查数学符号
        answerFromSource: false,
        checks,
      });
    }
  }

  return { items: all, figures };
}
