// 题库文件夹批量导入后台调度器：
// - 支持并发控制（1–3）、手动暂停/断点续读、重启自愈、单文件失败隔离、429 指数退避、SSE 实时进度推送
// - 桌面端直读本机文件夹；浏览器端通过 uploadItem 复用同一解析、分块断点与 AI 编排管线
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { ApiError } from '../errors.js';
import { describeVisionCapability, type VisionCapability } from '../harness/modelRouter.js';
import { isVisionNotSupportedError } from '../llm.js';
import { subjectOf } from '../shared/subjects.js';
import type {
  BankImportConfig,
  BankImportItemRecord,
  BankImportJobRecord,
  Repo,
} from '../storage/repo.js';
import { defaultBankAiExtractor, type ArrangedQuestionItem, type BankAiExtractor } from './aiArrange.js';
import {
  attachCroppedFiguresToItems,
  extractImageViaLocalOcr,
  IMPORT_FIGURE_WORDS,
  type LocalPageAnalyzer,
} from './imageFigures.js';
import { prepareImageForVision, saveImportedFigureAsset, type ImportedFigureRef } from './imageUtils.js';
import { analyzePageImageLocally, injectFigureAnchorsIntoPdfText, isLocalOcrSupported } from './localOcr.js';
import { parseDocxBuffer } from './parsers/docx.js';
import { parseJsonBankFile } from './parsers/json.js';
import { inspectPdfFile, renderPdfPageToBuffer, withTempPdfFile } from './parsers/pdf.js';
import { parseTextDocument, readTextFileWithBaseDir } from './parsers/text.js';

export type ImportSseListener = (event: string, data: unknown) => void;

interface ActiveRun {
  controller: AbortController;
  pauseRequested: boolean;
  cancelRequested: boolean;
  promise: Promise<void>;
}

const uid = (prefix: string) => `${prefix}${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
const FIGURE_WORDS = IMPORT_FIGURE_WORDS;

function isFatalJobError(e: unknown): boolean {
  if (e instanceof ApiError) {
    return e.code === 'QUOTA_EXCEEDED' || e.code === 'MODEL_NOT_CONFIGURED';
  }
  return false;
}

function isTransientError(e: unknown): boolean {
  if (e instanceof ApiError) {
    return e.status === 429 || e.status === 502 || e.status === 503 || e.status === 504 || e.code === 'RATE_LIMITED';
  }
  const msg = e instanceof Error ? e.message : String(e);
  return /429|timeout|ECONNRESET|ETIMEDOUT|network|fetch failed/i.test(msg);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolveFn, rejectFn) => {
    if (signal?.aborted) return rejectFn(new Error('ABORTED'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolveFn();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      rejectFn(new Error('ABORTED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortErr(e: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (e instanceof Error && (e.name === 'AbortError' || e.message === 'ABORTED')) return true;
  if (e instanceof ApiError && e.code === 'JOB_CANCELLED') return true;
  return false;
}

export class BankFolderImportManager {
  private readonly runs = new Map<string, ActiveRun>();
  private readonly listeners = new Map<string, Set<ImportSseListener>>();
  private readonly extractor: BankAiExtractor;
  private readonly customExtractor: boolean;
  private readonly visionCapabilityFn: () => VisionCapability;
  private readonly localAnalyzer?: LocalPageAnalyzer;

  constructor(
    private readonly repo: Repo,
    opts?: {
      extractor?: BankAiExtractor;
      visionCapabilityFn?: () => VisionCapability;
      localAnalyzer?: LocalPageAnalyzer;
    },
  ) {
    this.customExtractor = Boolean(opts?.extractor);
    this.extractor = opts?.extractor ?? defaultBankAiExtractor;
    this.visionCapabilityFn = opts?.visionCapabilityFn ?? (() => describeVisionCapability());
    this.localAnalyzer = opts?.localAnalyzer;
    // 启动自愈：将上次异常中断遗留的 running 任务恢复为 paused
    try {
      this.repo.recoverInterruptedImportJobs();
    } catch {
      /* 忽略低版本迁移测试 */
    }
  }

  isRunning(jobId: string): boolean {
    return this.runs.has(jobId);
  }

  subscribe(jobId: string, fn: ImportSseListener): () => void {
    let set = this.listeners.get(jobId);
    if (!set) {
      set = new Set();
      this.listeners.set(jobId, set);
    }
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && set.size === 0) this.listeners.delete(jobId);
    };
  }

  private emit(jobId: string, event: string, data: unknown) {
    const set = this.listeners.get(jobId);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(event, data);
      } catch {
        /* ignore dead listener */
      }
    }
  }

  /** 启动或从断点恢复执行本地文件夹导入任务。 */
  startLocalJob(jobId: string, identity: string): BankImportJobRecord {
    const job = this.repo.getBankImportJob(jobId);
    if (!job) throw new ApiError('NOT_FOUND', '找不到该导入任务。', 404);
    if (job.sourceMode !== 'local_dir') {
      const updated = this.repo.updateBankImportJob(jobId, { status: 'running', lastError: '' })!;
      this.emit(jobId, 'job_status', updated);
      return updated;
    }
    if (this.runs.has(jobId)) return job;
    if (!job.rootPath || !existsSync(job.rootPath)) {
      throw new ApiError('BAD_REQUEST', '原文件夹路径不存在或已被移动，请重新选择文件夹。', 400);
    }

    const updated = this.repo.updateBankImportJob(jobId, { status: 'running', lastError: '' })!;
    this.emit(jobId, 'job_status', updated);

    const controller = new AbortController();
    const run: ActiveRun = {
      controller,
      pauseRequested: false,
      cancelRequested: false,
      promise: Promise.resolve(),
    };
    run.promise = this.runLocalWorkerPool(jobId, identity, run).finally(() => {
      this.runs.delete(jobId);
    });
    this.runs.set(jobId, run);
    return updated;
  }

  /** 暂停正在运行的任务（已完成的 chunk 断点立即保留）。 */
  async pauseJob(jobId: string): Promise<BankImportJobRecord> {
    const job = this.repo.getBankImportJob(jobId);
    if (!job) throw new ApiError('NOT_FOUND', '找不到该导入任务。', 404);
    const active = this.runs.get(jobId);
    if (active) {
      active.pauseRequested = true;
      active.controller.abort();
      await active.promise.catch(() => undefined);
    } else if (job.status === 'running') {
      this.repo.updateBankImportJob(jobId, { status: 'paused' });
    }
    const fresh = this.repo.getBankImportJob(jobId)!;
    this.emit(jobId, 'job_status', fresh);
    return fresh;
  }

  /** 取消导入任务：立即终止正在执行的请求；rollback=true 时同时撤回已入库题目，否则保留已入库题目并跳过剩余文件。 */
  async cancelJob(
    jobId: string,
    opts?: { rollback?: boolean },
  ): Promise<{ job: BankImportJobRecord; items: BankImportItemRecord[]; deletedQuestions: number; deletedAssets: number }> {
    const job = this.repo.getBankImportJob(jobId);
    if (!job) throw new ApiError('NOT_FOUND', '找不到该导入任务。', 404);
    const active = this.runs.get(jobId);
    if (active) {
      active.cancelRequested = true;
      active.controller.abort();
      await active.promise.catch(() => undefined);
    }
    let deletedQuestions = 0;
    let deletedAssets = 0;
    if (opts?.rollback) {
      const rb = this.repo.rollbackBankImportJob(jobId);
      deletedQuestions = rb.deletedQuestions;
      deletedAssets = rb.deletedAssets;
    } else {
      this.repo.cancelBankImportJob(jobId);
    }
    const fresh = this.repo.getBankImportJob(jobId)!;
    const items = this.repo.listBankImportItems(jobId);
    this.emit(jobId, 'snapshot', { job: fresh, items, running: false });
    this.emit(jobId, 'job_status', fresh);
    this.emit(jobId, 'job_done', fresh);
    return { job: fresh, items, deletedQuestions, deletedAssets };
  }

  /** 等待某任务结束（供自动化测试使用）。 */
  async waitForIdle(jobId: string): Promise<BankImportJobRecord | null> {
    const active = this.runs.get(jobId);
    if (active) await active.promise.catch(() => undefined);
    return this.repo.getBankImportJob(jobId);
  }

  /** 供浏览器上传模式处理单个文件（同样支持分块断点与去重）。 */
  async processUploadedItem(opts: {
    jobId: string;
    itemId: string;
    buffer: Uint8Array;
    auxAssets?: Map<string, Uint8Array>;
    identity: string;
    signal?: AbortSignal;
  }): Promise<BankImportItemRecord> {
    const job = this.repo.getBankImportJob(opts.jobId);
    if (!job) throw new ApiError('NOT_FOUND', '导入任务不存在。', 404);
    if (job.status === 'cancelled') throw new ApiError('JOB_CANCELLED', '该导入任务已取消。', 409);
    const item = this.repo.getBankImportItem(opts.itemId);
    if (!item || item.jobId !== opts.jobId) throw new ApiError('NOT_FOUND', '导入文件项不存在。', 404);
    if (item.status === 'done') return item;

    if (job.status !== 'running') {
      this.repo.updateBankImportJob(job.id, { status: 'running', lastError: '' });
    }
    const signal = opts.signal ?? new AbortController().signal;
    const knownKps = this.repo.listBank({ limit: 1 }).knowledgePoints;
    this.repo.updateBankImportItem(item.id, { status: 'processing', errorCode: '', errorMessage: '' });
    this.emit(job.id, 'item_update', this.repo.getBankImportItem(item.id));

    try {
      await this.executeItemFromBuffer(job, item, opts.buffer, opts.auxAssets, knownKps, opts.identity, signal);
    } catch (e) {
      if (isAbortErr(e, signal)) {
        this.repo.updateBankImportItem(item.id, { status: 'pending' });
        this.repo.recomputeBankImportStats(job.id);
        throw e;
      }
      const msg = e instanceof Error ? e.message : String(e);
      const code = e instanceof ApiError ? e.code : 'PARSE_OR_AI_ERROR';
      this.repo.updateBankImportItem(item.id, {
        status: 'failed',
        errorCode: code,
        errorMessage: msg.slice(0, 400),
        retryCount: item.retryCount + 1,
      });
      this.repo.recomputeBankImportStats(job.id);
      this.emit(job.id, 'item_update', this.repo.getBankImportItem(item.id));
      if (isFatalJobError(e)) {
        const paused = this.repo.updateBankImportJob(job.id, { status: 'paused', lastError: msg })!;
        this.emit(job.id, 'job_status', paused);
        throw e;
      }
      return this.repo.getBankImportItem(item.id)!;
    }

    const stats = this.repo.recomputeBankImportStats(job.id);
    const updatedItem = this.repo.getBankImportItem(item.id)!;
    this.emit(job.id, 'item_update', updatedItem);
    const latestJob = this.repo.getBankImportJob(job.id);
    if (!latestJob || latestJob.status === 'cancelled') {
      return updatedItem;
    }
    if (stats.pendingFiles === 0 && stats.processingFiles === 0) {
      const doneJob = this.repo.updateBankImportJob(job.id, {
        status: stats.failedFiles > 0 && stats.doneFiles === 0 ? 'failed' : 'completed',
      })!;
      this.emit(job.id, 'job_status', doneJob);
    } else {
      this.emit(job.id, 'job_status', this.repo.getBankImportJob(job.id));
    }
    return updatedItem;
  }

  private async runLocalWorkerPool(jobId: string, identity: string, run: ActiveRun): Promise<void> {
    const job = this.repo.getBankImportJob(jobId);
    if (!job) return;

    const queue = this.repo
      .listBankImportItems(jobId)
      .filter((it) => it.selected && it.status === 'pending');

    if (!queue.length) {
      const stats = this.repo.recomputeBankImportStats(jobId);
      const nextStatus = stats.failedFiles > 0 && stats.doneFiles === 0 ? 'failed' : 'completed';
      const doneJob = this.repo.updateBankImportJob(jobId, { status: nextStatus })!;
      this.emit(jobId, 'job_status', doneJob);
      return;
    }

    const concurrency = Math.max(1, Math.min(3, Math.floor(job.config.concurrency || 2)));
    const knownKps = this.repo.listBank({ limit: 1 }).knowledgePoints;
    let cursor = 0;
    let fatalError = '';

    const worker = async () => {
      for (;;) {
        if (run.pauseRequested || run.cancelRequested || run.controller.signal.aborted || fatalError) return;
        const idx = cursor++;
        if (idx >= queue.length) return;
        const item = this.repo.getBankImportItem(queue[idx].id);
        if (!item || !item.selected || item.status !== 'pending') continue;

        this.repo.updateBankImportItem(item.id, { status: 'processing', errorCode: '', errorMessage: '' });
        this.repo.recomputeBankImportStats(jobId);
        this.emit(jobId, 'item_update', this.repo.getBankImportItem(item.id));
        this.emit(jobId, 'job_status', this.repo.getBankImportJob(jobId));

        try {
          await this.executeLocalItem(job, item, knownKps, identity, run.controller.signal);
          this.emit(jobId, 'item_update', this.repo.getBankImportItem(item.id));
          this.emit(jobId, 'job_status', this.repo.getBankImportJob(jobId));
        } catch (e) {
          if (isAbortErr(e, run.controller.signal)) {
            // 被暂停/取消：回退为 pending，保留已落库的 chunkDone 断点
            this.repo.updateBankImportItem(item.id, { status: 'pending' });
            this.repo.recomputeBankImportStats(jobId);
            this.emit(jobId, 'item_update', this.repo.getBankImportItem(item.id));
            return;
          }
          const msg = e instanceof Error ? e.message : String(e);
          const code = e instanceof ApiError ? e.code : 'IMPORT_ERROR';
          if (isFatalJobError(e)) {
            fatalError = msg;
            this.repo.updateBankImportItem(item.id, { status: 'pending' });
            this.repo.recomputeBankImportStats(jobId);
            run.pauseRequested = true;
            run.controller.abort();
            return;
          }
          this.repo.updateBankImportItem(item.id, {
            status: 'failed',
            errorCode: code,
            errorMessage: msg.slice(0, 400),
            retryCount: item.retryCount + 1,
          });
          this.repo.recomputeBankImportStats(jobId);
          this.emit(jobId, 'item_update', this.repo.getBankImportItem(item.id));
          this.emit(jobId, 'job_status', this.repo.getBankImportJob(jobId));
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));

    const cur = this.repo.getBankImportJob(jobId);
    if (!cur || cur.status === 'cancelled' || run.cancelRequested) return;

    const stats = this.repo.recomputeBankImportStats(jobId);
    if (fatalError) {
      const paused = this.repo.updateBankImportJob(jobId, { status: 'paused', lastError: fatalError })!;
      this.emit(jobId, 'job_status', paused);
    } else if (run.pauseRequested) {
      const paused = this.repo.updateBankImportJob(jobId, { status: 'paused' })!;
      this.emit(jobId, 'job_status', paused);
    } else {
      const finalStatus =
        stats.pendingFiles > 0
          ? 'paused'
          : stats.failedFiles > 0 && stats.doneFiles === 0
            ? 'failed'
            : 'completed';
      const doneJob = this.repo.updateBankImportJob(jobId, { status: finalStatus })!;
      this.emit(jobId, 'job_status', doneJob);
      this.emit(jobId, 'job_done', doneJob);
    }
  }

  private resolveSafeLocalPath(rootPath: string, relPath: string): string {
    const rootAbs = resolve(rootPath);
    const full = resolve(rootAbs, relPath);
    if (full !== rootAbs && !full.startsWith(rootAbs + sep)) {
      throw new Error('非法文件路径（超出所选文件夹范围）。');
    }
    if (!existsSync(full)) throw new Error(`找不到文件：${relPath}`);
    return full;
  }

  private async callWithRetry<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal.aborted) throw new Error('ABORTED');
      try {
        return await fn();
      } catch (e) {
        lastErr = e;
        if (isAbortErr(e, signal) || isFatalJobError(e) || !isTransientError(e) || attempt === 2) {
          throw e;
        }
        await sleep(1500 * Math.pow(2, attempt), signal);
      }
    }
    throw lastErr;
  }

  private buildQuestionRecords(
    job: BankImportJobRecord,
    item: BankImportItemRecord,
    arranged: ArrangedQuestionItem[],
    chunkIndex: number,
    figures?: Map<string, ImportedFigureRef>,
  ): Record<string, unknown>[] {
    const cfg = job.config;
    const now = Date.now();
    const baseSubject = cfg.autoInferMetaFromPath && item.inferredMeta.subject ? item.inferredMeta.subject : cfg.subject;
    const baseGrade = cfg.autoInferMetaFromPath && item.inferredMeta.grade ? item.inferredMeta.grade : cfg.grade;

    const tagSet = new Set<string>();
    if (cfg.batchTag.trim()) tagSet.add(cfg.batchTag.trim().slice(0, 20));
    if (cfg.autoTagFromPath) {
      for (const t of item.inferredMeta.tags ?? []) tagSet.add(t);
    }
    const baseTags = [...tagSet].slice(0, 8);

    return arranged
      .filter((it) => it.stem.trim())
      .map((it, idx) => {
        const subject = subjectOf(it.subject || baseSubject);
        const grade = (it.grade || baseGrade || '').trim().slice(0, 20);
        const fig = it.figureRef && figures ? figures.get(it.figureRef) : undefined;
        const needsFig = !fig && (Boolean(it.needsFigure) || FIGURE_WORDS.test(it.stem));
        const figureObj = fig
          ? {
              required: true,
              image: {
                assetId: fig.assetId,
                sha: fig.sha,
                width: fig.width,
                height: fig.height,
                origin: 'board-image',
                originRef: item.relPath.slice(0, 80),
                attachedAt: now,
              },
            }
          : needsFig
            ? { required: true }
            : undefined;

        const reviewed = cfg.markSourceAnsweredReviewed ? Boolean(it.answerFromSource) : false;

        return {
          id: uid('bk_'),
          origin: 'own',
          subject,
          grade,
          type: it.type,
          difficulty: it.difficulty || cfg.difficulty || '中等',
          reviewed,
          tags: baseTags,
          source: {
            origin: 'folder',
            batchId: job.id,
            relPath: item.relPath,
            fileHash: item.fileHash,
            chunkIndex,
            answerFromSource: it.answerFromSource,
          },
          question: {
            type: it.type,
            stem: it.stem.trim(),
            options: it.type === '单选' || it.type === '多选' ? it.options : [],
            answer: it.answer.trim() || '略',
            explanation: it.explanation.trim() || '略',
            sourceRegionIds: [],
            checks: it.checks ?? [],
            knowledgePoints: it.knowledgePoints,
            needsFigure: needsFig,
            ...(figureObj ? { figure: figureObj } : {}),
          },
          usageCount: 0,
          createdAt: now - idx,
          updatedAt: now - idx,
        };
      });
  }

  private async executeLocalItem(
    job: BankImportJobRecord,
    item: BankImportItemRecord,
    knownKps: string[],
    identity: string,
    signal: AbortSignal,
  ): Promise<void> {
    const absPath = this.resolveSafeLocalPath(job.rootPath, item.relPath);
    if (item.fileType === 'markdown' || item.fileType === 'text') {
      const parsed = readTextFileWithBaseDir(absPath, this.repo);
      await this.runTextChunks(job, item, parsed.chunks, parsed.figures, knownKps, identity, signal);
      return;
    }
    if (item.fileType === 'pdf') {
      await this.runPdfAtPath(job, item, absPath, knownKps, identity, signal);
      return;
    }
    const buf = new Uint8Array(readFileSync(absPath));
    await this.executeItemFromBuffer(job, item, buf, undefined, knownKps, identity, signal);
  }

  private async executeItemFromBuffer(
    job: BankImportJobRecord,
    item: BankImportItemRecord,
    buf: Uint8Array,
    auxAssets: Map<string, Uint8Array> | undefined,
    knownKps: string[],
    identity: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (item.fileType === 'markdown' || item.fileType === 'text') {
      const raw = new TextDecoder('utf-8').decode(buf);
      const parsed = parseTextDocument(raw, { repo: this.repo, uploadedAssets: auxAssets });
      await this.runTextChunks(job, item, parsed.chunks, parsed.figures, knownKps, identity, signal);
      return;
    }
    if (item.fileType === 'docx') {
      const parsed = parseDocxBuffer(buf, { repo: this.repo });
      await this.runTextChunks(job, item, parsed.chunks, parsed.figures, knownKps, identity, signal);
      return;
    }
    if (item.fileType === 'json') {
      const raw = new TextDecoder('utf-8').decode(buf);
      await this.runJsonFile(job, item, raw, knownKps, identity, signal);
      return;
    }
    if (item.fileType === 'image') {
      await this.runImageBuffer(job, item, buf, knownKps, identity, signal);
      return;
    }
    if (item.fileType === 'pdf') {
      await withTempPdfFile(buf, (tmpPdf) => this.runPdfAtPath(job, item, tmpPdf, knownKps, identity, signal));
      return;
    }
    throw new Error(`不支持的文件类型：${item.fileType}`);
  }

  private async runTextChunks(
    job: BankImportJobRecord,
    item: BankImportItemRecord,
    chunks: string[],
    figures: Map<string, ImportedFigureRef>,
    knownKps: string[],
    identity: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (!chunks.length) {
      this.repo.updateBankImportItem(item.id, { status: 'done', chunkTotal: 1, chunkDone: 1 });
      this.repo.recomputeBankImportStats(job.id);
      return;
    }
    const cfg = job.config;
    const subject = cfg.autoInferMetaFromPath && item.inferredMeta.subject ? item.inferredMeta.subject : cfg.subject;
    const grade = cfg.autoInferMetaFromPath && item.inferredMeta.grade ? item.inferredMeta.grade : cfg.grade;

    const startChunk = Math.min(item.chunkDone, chunks.length);
    if (item.chunkTotal !== chunks.length) {
      this.repo.updateBankImportItem(item.id, { chunkTotal: chunks.length });
      this.repo.recomputeBankImportStats(job.id);
    }

    for (let c = startChunk; c < chunks.length; c++) {
      if (signal.aborted) throw new Error('ABORTED');
      const chunkText = chunks[c];
      const refsInChunk = [...chunkText.matchAll(/\[图:(fig_\d+)/g)].map((m) => m[1]);
      const arranged = await this.callWithRetry(
        () =>
          this.extractor.extractFromTextChunk(
            {
              text: chunkText,
              relPath: item.relPath,
              chunkIndex: c,
              chunkTotal: chunks.length,
              subject,
              grade,
              difficulty: cfg.difficulty,
              knownKnowledgePoints: knownKps,
              preserveOriginalAnswer: cfg.preserveOriginalAnswer,
              availableFigureRefs: [...new Set(refsInChunk)],
            },
            { identity, signal },
          ),
        signal,
      );
      const records = this.buildQuestionRecords(job, item, arranged, c, figures);
      this.repo.commitImportChunk({
        jobId: job.id,
        itemId: item.id,
        chunkDone: c + 1,
        chunkTotal: chunks.length,
        questions: records,
        deduplicate: cfg.deduplicate,
        overwriteDuplicate: cfg.overwriteDuplicate,
        markDone: c === chunks.length - 1,
      });
      this.emit(job.id, 'item_progress', this.repo.getBankImportItem(item.id));
    }
  }

  private async runJsonFile(
    job: BankImportJobRecord,
    item: BankImportItemRecord,
    rawText: string,
    knownKps: string[],
    identity: string,
    signal: AbortSignal,
  ): Promise<void> {
    const cfg = job.config;
    const subject = cfg.autoInferMetaFromPath && item.inferredMeta.subject ? item.inferredMeta.subject : cfg.subject;
    const grade = cfg.autoInferMetaFromPath && item.inferredMeta.grade ? item.inferredMeta.grade : cfg.grade;
    const parsed = parseJsonBankFile(rawText, { subject, grade, difficulty: cfg.difficulty });
    if (!parsed.length) {
      this.repo.updateBankImportItem(item.id, { status: 'done', chunkTotal: 1, chunkDone: 1 });
      this.repo.recomputeBankImportStats(job.id);
      return;
    }

    const batchSize = 20;
    const totalChunks = Math.ceil(parsed.length / batchSize);
    const startChunk = Math.min(item.chunkDone, totalChunks);
    if (item.chunkTotal !== totalChunks) {
      this.repo.updateBankImportItem(item.id, { chunkTotal: totalChunks });
    }

    for (let c = startChunk; c < totalChunks; c++) {
      if (signal.aborted) throw new Error('ABORTED');
      const slice = parsed.slice(c * batchSize, (c + 1) * batchSize);

      let arranged: ArrangedQuestionItem[];
      if (cfg.jsonAiEnrich && slice.some((q) => !q.knowledgePoints.length || q.explanation === '略' || q.answer === '略')) {
        const textBlock = slice
          .map(
            (q, i) =>
              `${i + 1}. [${q.type}] ${q.stem}\n${q.options.map((o) => `${o.label}. ${o.text}`).join('\n')}\n答案：${q.answer}\n解析：${q.explanation}`,
          )
          .join('\n\n---\n\n');
        arranged = await this.callWithRetry(
          () =>
            this.extractor.extractFromTextChunk(
              {
                text: textBlock,
                relPath: item.relPath,
                chunkIndex: c,
                chunkTotal: totalChunks,
                subject,
                grade,
                difficulty: cfg.difficulty,
                knownKnowledgePoints: knownKps,
                preserveOriginalAnswer: cfg.preserveOriginalAnswer,
                availableFigureRefs: [],
              },
              { identity, signal },
            ),
          signal,
        );
      } else {
        arranged = slice.map((q) => ({
          type: q.type,
          stem: q.stem,
          options: q.options,
          answer: q.answer,
          answerFromSource: q.answerFromSource,
          explanation: q.explanation,
          knowledgePoints: q.knowledgePoints,
          difficulty: q.difficulty,
          grade: q.grade || grade,
          subject: q.subject || subject,
          needsFigure: q.needsFigure,
          checks: [],
        }));
      }

      const records = this.buildQuestionRecords(job, item, arranged, c);
      this.repo.commitImportChunk({
        jobId: job.id,
        itemId: item.id,
        chunkDone: c + 1,
        chunkTotal: totalChunks,
        questions: records,
        deduplicate: cfg.deduplicate,
        overwriteDuplicate: cfg.overwriteDuplicate,
        markDone: c === totalChunks - 1,
      });
      this.emit(job.id, 'item_progress', this.repo.getBankImportItem(item.id));
    }
  }

  /**
   * 统一处理单张试卷图或单页扫描 PDF 图像：
   * 1. 若配置了多模态 Vision 模型（或测试注入自定义 extractor）：优先走多模态识图 + figureBox/本机版面自动裁切配图；
   * 2. 若当前识图槽位是纯文本模型（如 DeepSeek）或运行时返回 VISION_NOT_SUPPORTED：
   *    - 开启了 localOcrFallback 且本机支持 OCR → 走 macOS Apple Vision OCR + 配图自动裁切 → 交由纯文本模型编排（标待核对）；
   *    - 否则抛出清晰的 VISION_NOT_SUPPORTED 提示引导。
   */
  private async extractQuestionsFromImageBuffer(opts: {
    job: BankImportJobRecord;
    item: BankImportItemRecord;
    buf: Uint8Array;
    relPath: string;
    subject: string;
    grade: string;
    knownKps: string[];
    identity: string;
    signal: AbortSignal;
    preRenderedDataUrl?: string;
  }): Promise<{ items: ArrangedQuestionItem[]; figures: Map<string, ImportedFigureRef> }> {
    const cfg = opts.job.config;
    const cap = this.visionCapabilityFn();
    const canLocalOcr = Boolean(this.localAnalyzer || isLocalOcrSupported());
    // 若使用真实默认模型且已判定为纯文本模型（如 DeepSeek），不再浪费一次必然 400 的多模态请求
    const knownTextOnly = !this.customExtractor && cap.configured && !cap.supportsVision;

    const runLocalFallback = () =>
      extractImageViaLocalOcr({
        repo: this.repo,
        extractor: this.extractor,
        imageBuf: opts.buf,
        relPath: opts.relPath,
        subject: opts.subject,
        grade: opts.grade,
        difficulty: cfg.difficulty,
        knownKnowledgePoints: opts.knownKps,
        preserveOriginalAnswer: cfg.preserveOriginalAnswer,
        ctx: { identity: opts.identity, signal: opts.signal },
        localAnalyzer: this.localAnalyzer,
        callWithRetry: (fn) => this.callWithRetry(fn, opts.signal),
      });

    if (knownTextOnly) {
      if (cfg.localOcrFallback && canLocalOcr) {
        return runLocalFallback();
      }
      throw new ApiError('VISION_NOT_SUPPORTED', cap.reason, 400);
    }

    let arranged: ArrangedQuestionItem[];
    try {
      const dataUrl = opts.preRenderedDataUrl ?? (await prepareImageForVision(opts.buf, opts.relPath)).dataUrl;
      arranged = await this.callWithRetry(
        () =>
          this.extractor.extractFromImage(
            {
              imageDataUrl: dataUrl,
              subject: opts.subject,
              grade: opts.grade,
              difficulty: cfg.difficulty,
            },
            { identity: opts.identity, signal: opts.signal },
          ),
        opts.signal,
      );
    } catch (e) {
      if (isVisionNotSupportedError(e) && cfg.localOcrFallback && canLocalOcr) {
        return runLocalFallback();
      }
      throw e;
    }

    return attachCroppedFiguresToItems({
      repo: this.repo,
      imageBuf: opts.buf,
      fallbackName: opts.relPath,
      items: arranged,
      localAnalyzer: this.localAnalyzer,
    });
  }

  private async runImageBuffer(
    job: BankImportJobRecord,
    item: BankImportItemRecord,
    buf: Uint8Array,
    knownKps: string[],
    identity: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (item.chunkDone >= 1) {
      this.repo.updateBankImportItem(item.id, { status: 'done', chunkTotal: 1, chunkDone: 1 });
      this.repo.recomputeBankImportStats(job.id);
      return;
    }
    const cfg = job.config;
    const subject = cfg.autoInferMetaFromPath && item.inferredMeta.subject ? item.inferredMeta.subject : cfg.subject;
    const grade = cfg.autoInferMetaFromPath && item.inferredMeta.grade ? item.inferredMeta.grade : cfg.grade;
    const { items: arranged, figures } = await this.extractQuestionsFromImageBuffer({
      job,
      item,
      buf,
      relPath: item.relPath,
      subject,
      grade,
      knownKps,
      identity,
      signal,
    });
    const records = this.buildQuestionRecords(job, item, arranged, 0, figures);
    this.repo.commitImportChunk({
      jobId: job.id,
      itemId: item.id,
      chunkDone: 1,
      chunkTotal: 1,
      questions: records,
      deduplicate: cfg.deduplicate,
      overwriteDuplicate: cfg.overwriteDuplicate,
      markDone: true,
    });
    this.emit(job.id, 'item_progress', this.repo.getBankImportItem(item.id));
  }

  private async runPdfAtPath(
    job: BankImportJobRecord,
    item: BankImportItemRecord,
    absPath: string,
    knownKps: string[],
    identity: string,
    signal: AbortSignal,
  ): Promise<void> {
    const inspected = await inspectPdfFile(absPath, job.config.pdfVisionMode);
    if (!inspected.pages.length) {
      this.repo.updateBankImportItem(item.id, { status: 'done', chunkTotal: 1, chunkDone: 1 });
      this.repo.recomputeBankImportStats(job.id);
      return;
    }

    const cfg = job.config;
    const subject = cfg.autoInferMetaFromPath && item.inferredMeta.subject ? item.inferredMeta.subject : cfg.subject;
    const grade = cfg.autoInferMetaFromPath && item.inferredMeta.grade ? item.inferredMeta.grade : cfg.grade;
    const totalPages = inspected.pages.length;
    const startPage = Math.min(item.chunkDone, totalPages);

    if (item.chunkTotal !== totalPages) {
      this.repo.updateBankImportItem(item.id, { chunkTotal: totalPages });
      this.repo.recomputeBankImportStats(job.id);
    }

    for (let p = startPage; p < totalPages; p++) {
      if (signal.aborted) throw new Error('ABORTED');
      const page = inspected.pages[p];
      let arranged: ArrangedQuestionItem[] = [];
      let pageFigures = new Map<string, ImportedFigureRef>();

      if (page.needsVision) {
        const rendered = await renderPdfPageToBuffer(absPath, page.pageIndex, 1600);
        const extracted = await this.extractQuestionsFromImageBuffer({
          job,
          item,
          buf: rendered.buf,
          relPath: `${item.relPath}#p${p + 1}.jpg`,
          subject,
          grade,
          knownKps,
          identity,
          signal,
          preRenderedDataUrl: rendered.dataUrl,
        });
        arranged = extracted.items;
        pageFigures = extracted.figures;
      } else if (page.text.trim()) {
        let pageText = page.text.slice(0, 8000);
        // 文字型 PDF 若题干提到「如图/下图/展开图」等配图词，自动渲染该页检测并裁切非文字配图、注入 [图:fig_N] 锚点，
        // 让纯文本模型（包括 DeepSeek）也能将清晰的 PDF 文字与高清配图一并入库。
        if (FIGURE_WORDS.test(pageText) && (this.localAnalyzer || isLocalOcrSupported())) {
          try {
            const rendered = await renderPdfPageToBuffer(absPath, page.pageIndex, 1600);
            const analyzer = this.localAnalyzer ?? analyzePageImageLocally;
            const analysis = await analyzer(rendered.buf, `${item.relPath}#p${p + 1}.jpg`);
            for (const d of analysis.diagrams) {
              const saved = saveImportedFigureAsset(
                this.repo,
                d.buf,
                `${item.relPath}_p${p + 1}_${d.refKey}.png`,
                d.refKey,
              );
              if (saved) pageFigures.set(d.refKey, saved);
            }
            if (pageFigures.size > 0) {
              const kept = analysis.diagrams.filter((d) => pageFigures.has(d.refKey));
              pageText = injectFigureAnchorsIntoPdfText(pageText, kept);
            }
          } catch {
            /* 渲染或裁图异常不阻塞文字题入库 */
          }
        }
        const availableFigureRefs = [...new Set([...pageText.matchAll(/\[图:(fig_\d+)/g)].map((m) => m[1]).filter((k) => pageFigures.has(k)))];
        arranged = await this.callWithRetry(
          () =>
            this.extractor.extractFromTextChunk(
              {
                text: pageText,
                relPath: `${item.relPath}#p${p + 1}`,
                chunkIndex: p,
                chunkTotal: totalPages,
                subject,
                grade,
                difficulty: cfg.difficulty,
                knownKnowledgePoints: knownKps,
                preserveOriginalAnswer: cfg.preserveOriginalAnswer,
                availableFigureRefs,
              },
              { identity, signal },
            ),
          signal,
        );
      }

      const records = this.buildQuestionRecords(job, item, arranged, p, pageFigures);
      this.repo.commitImportChunk({
        jobId: job.id,
        itemId: item.id,
        chunkDone: p + 1,
        chunkTotal: totalPages,
        questions: records,
        deduplicate: cfg.deduplicate,
        overwriteDuplicate: cfg.overwriteDuplicate,
        markDone: p === totalPages - 1,
      });
      this.emit(job.id, 'item_progress', this.repo.getBankImportItem(item.id));
    }
  }
}

export function buildDefaultImportConfig(partial?: Partial<BankImportConfig>, folderName = ''): BankImportConfig {
  return {
    subject: subjectOf(partial?.subject),
    grade: (partial?.grade ?? '').trim().slice(0, 20),
    difficulty: (['基础', '中等', '提高'].includes(String(partial?.difficulty)) ? partial!.difficulty : '中等')!,
    autoTagFromPath: partial?.autoTagFromPath ?? true,
    autoInferMetaFromPath: partial?.autoInferMetaFromPath ?? true,
    preserveOriginalAnswer: partial?.preserveOriginalAnswer ?? true,
    markSourceAnsweredReviewed: partial?.markSourceAnsweredReviewed ?? false,
    deduplicate: partial?.deduplicate ?? true,
    overwriteDuplicate: partial?.overwriteDuplicate ?? false,
    pdfVisionMode: partial?.pdfVisionMode ?? false,
    localOcrFallback: partial?.localOcrFallback ?? false,
    jsonAiEnrich: partial?.jsonAiEnrich ?? false,
    concurrency: Math.max(1, Math.min(3, Math.floor(partial?.concurrency ?? 2))),
    batchTag: (partial?.batchTag ?? folderName).trim().slice(0, 20),
  };
}
