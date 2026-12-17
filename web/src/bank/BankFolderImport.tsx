// 题库文件夹批量 AI 编排导入面板（支持桌面原生目录 / 浏览器目录、断点续读、单文件重试、整批撤销）。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Difficulty, VisionCapability } from '../ai/types';
import { QuestionFigureView } from '../figures/QuestionFigureView';
import { getDesktopBridge } from '../harness/desktopBridge';
import type { SubjectId } from '../subjects/subjects';
import { askChoice, askConfirm } from '../ui/ChoiceDialog';
import { showModelError } from '../ui/ModelErrorDialog';
import { Switch } from '../ui/controls';
import { Icon } from '../ui/icons';
import { MathText } from '../ui/MathText';
import { SegGroup } from '../ui/Segmented';
import { ui, useUi } from '../ui/uiStore';
import {
  cancelBankImportJob,
  deleteBankImportJob,
  getBankImportJob,
  listBankImportJobQuestions,
  listBankImportJobs,
  patchBankImportJob,
  pauseBankImportJob,
  retryBankImportFailed,
  rollbackBankImportJob,
  scanBrowserBankFolder,
  scanLocalBankFolder,
  startBankImportJob,
  subscribeBankImportEvents,
  uploadBankImportItem,
} from './api';
import { bankImportStore } from './importStore';
import type {
  BankImportConfig,
  BankImportFileType,
  BankImportItem,
  BankImportItemStatus,
  BankImportJob,
  BankQuestion,
} from './types';

type Notify = (m: string, k?: 'info' | 'error') => void;

interface Props {
  subject: SubjectId;
  grade: string;
  difficulty: Difficulty;
  aiReady: { ok: boolean; reason?: string };
  initialJobId?: string;
  onSaved: () => void;
  onClose: () => void;
  onViewBatch?: (batchId: string, label: string) => void;
  notify: Notify;
}

const FILE_TYPE_LABEL: Record<BankImportFileType, string> = {
  markdown: 'MD',
  text: 'TXT',
  json: 'JSON',
  image: '图片',
  docx: 'Word',
  pdf: 'PDF',
};

const ITEM_STATUS_LABEL: Record<BankImportItemStatus, string> = {
  pending: '待处理',
  processing: '处理中',
  done: '已完成',
  failed: '失败',
  skipped: '已跳过',
};

const JOB_STATUS_LABEL: Record<BankImportJob['status'], string> = {
  scanning: '扫描中',
  ready: '就绪',
  running: '导入中',
  paused: '已暂停（断点已保存）',
  completed: '已完成',
  failed: '存在失败',
  cancelled: '已取消',
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function sha256Hex(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // 非安全上下文兜底：FNV + 长度
  const u8 = new Uint8Array(buf);
  let h = 2166136261;
  for (let i = 0; i < u8.length; i++) {
    h ^= u8[i];
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16)}_${u8.length}`;
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function resolveRelativePath(baseFileRel: string, rawRef: string): string {
  const clean = rawRef.split(/[?#]/)[0].trim();
  const baseParts = baseFileRel.split('/').slice(0, -1);
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join('/');
}

function normalizeBrowserRelPath(file: File): { folderName: string; relPath: string } {
  const raw = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
  const parts = raw.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return { folderName: parts[0], relPath: parts.slice(1).join('/') };
  }
  return { folderName: '题库文件夹', relPath: file.name };
}

export function BankFolderImport({
  subject,
  grade,
  difficulty,
  aiReady,
  initialJobId,
  onSaved,
  onClose,
  onViewBatch,
  notify,
}: Props) {
  const desktop = getDesktopBridge();
  const dirInputRef = useRef<HTMLInputElement>(null);
  const browserFilesRef = useRef<Map<string, File>>(new Map());
  const browserRunAbortRef = useRef<AbortController | null>(null);

  const [recentJobs, setRecentJobs] = useState<BankImportJob[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [showPathInput, setShowPathInput] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [job, setJob] = useState<BankImportJob | null>(null);
  const [items, setItems] = useState<BankImportItem[]>([]);
  const [visionCap, setVisionCap] = useState<VisionCapability | null>(null);
  const [scanMeta, setScanMeta] = useState<{
    ignoredCount: number;
    embeddedImageCount: number;
    truncated: boolean;
    previouslyImportedCount: number;
  } | null>(null);
  const settingsTab = useUi().settingsTab;
  const prevSettingsTabRef = useRef(settingsTab);

  const [statusFilter, setStatusFilter] = useState<'all' | BankImportItemStatus>('all');
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [itemQuestions, setItemQuestions] = useState<Record<string, BankQuestion[]>>({});
  const [loadingItemQ, setLoadingItemQ] = useState<string | null>(null);
  const [browserRunning, setBrowserRunning] = useState(false);

  const refreshRecent = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const res = await listBankImportJobs();
      setRecentJobs(res.jobs);
      if (res.visionCapability) setVisionCap(res.visionCapability);
    } catch {
      /* ignore */
    } finally {
      setLoadingJobs(false);
    }
  }, []);

  // 从「模型设置」弹窗返回后立即刷新识图能力状态
  useEffect(() => {
    if (prevSettingsTabRef.current && !settingsTab) {
      void refreshRecent();
    }
    prevSettingsTabRef.current = settingsTab;
  }, [settingsTab, refreshRecent]);

  const openJob = useCallback(
    async (jobId: string) => {
      setBusyAction(true);
      try {
        const res = await getBankImportJob(jobId);
        setJob(res.job);
        setItems(res.items);
        if (res.visionCapability) setVisionCap(res.visionCapability);
        setScanMeta(null);
      } catch (e) {
        notify(`加载任务失败：${e instanceof Error ? e.message : String(e)}`, 'error');
      } finally {
        setBusyAction(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    bankImportStore.setDialogOpen(true);
    return () => bankImportStore.setDialogOpen(false);
  }, []);

  useEffect(() => {
    void refreshRecent();
    if (initialJobId) {
      void openJob(initialJobId);
    }
  }, [initialJobId, openJob, refreshRecent]);

  // 订阅 SSE 实时进度
  useEffect(() => {
    if (!job) return;
    if (job.sourceMode !== 'local_dir' && job.status !== 'running') return;
    const unsub = subscribeBankImportEvents(job.id, (ev) => {
      if (ev.event === 'snapshot') {
        setJob(ev.data.job);
        setItems(ev.data.items);
        bankImportStore.syncJob(ev.data.job, ev.data.items.find((it) => it.status === 'processing') ?? null);
      } else if (ev.event === 'job_status' || ev.event === 'job_done') {
        setJob(ev.data);
        bankImportStore.syncJob(ev.data);
        if (ev.event === 'job_done' || ev.data.status === 'completed') {
          onSaved();
          void refreshRecent();
        }
      } else if (ev.event === 'item_update' || ev.event === 'item_progress') {
        const updated = ev.data;
        setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      }
    });
    return () => unsub();
  }, [job?.id, job?.sourceMode, onSaved, refreshRecent]);

  // 当顶部学科 / 学段 / 默认难度变化且任务尚未启动（ready）时同步更新默认配置
  const syncTopDefaults = useCallback(
    async (patch: Partial<BankImportConfig>) => {
      if (!job || job.status !== 'ready') return;
      try {
        const res = await patchBankImportJob(job.id, { config: patch });
        setJob(res.job);
      } catch {
        /* ignore */
      }
    },
    [job],
  );

  useEffect(() => {
    if (job && job.status === 'ready') {
      if (job.config.subject !== subject || job.config.grade !== grade || job.config.difficulty !== difficulty) {
        void syncTopDefaults({ subject, grade, difficulty });
      }
    }
  }, [subject, grade, difficulty, job, syncTopDefaults]);

  const handleScanLocalPath = async (rootPath: string) => {
    const clean = rootPath.trim();
    if (!clean) return notify('请输入或选择一个本地文件夹路径', 'error');
    setScanning(true);
    try {
      const res = await scanLocalBankFolder({
        rootPath: clean,
        skipPreviouslyImported: true,
        config: { subject, grade, difficulty },
      });
      setJob(res.job);
      setItems(res.items);
      if (res.visionCapability) setVisionCap(res.visionCapability);
      setScanMeta(res.scanMeta);
      setShowPathInput(false);
      void refreshRecent();
      if (!res.items.length) {
        notify('该文件夹内未发现支持的题库文件（MD / TXT / JSON / 图片 / Word / PDF）', 'error');
      }
    } catch (e) {
      notify(`扫描失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setScanning(false);
    }
  };

  const handlePickNativeFolder = async () => {
    if (desktop?.pickFolder) {
      const res = await desktop.pickFolder();
      if (res.canceled) return;
      if (res.ok && res.path) {
        await handleScanLocalPath(res.path);
        return;
      }
      if (res.message) notify(res.message, 'error');
    }
    dirInputRef.current?.click();
  };

  const handleBrowserDirSelected = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    setScanning(true);
    try {
      const all = Array.from(fileList);
      let folderName = '题库文件夹';
      const fileMap = new Map<string, File>();
      const manifest: { relPath: string; fileHash: string; fileSize: number; mtimeMs: number }[] = [];

      // 收集 Markdown 引用的本地图片，避免当作独立识图文件
      const mdImageRefs = new Set<string>();
      for (const f of all) {
        const norm = normalizeBrowserRelPath(f);
        folderName = norm.folderName;
        fileMap.set(norm.relPath, f);
        if (/\.(?:md|markdown)$/i.test(norm.relPath)) {
          try {
            const text = await f.text();
            for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?/g)) {
              const ref = m[1];
              if (ref && !/^(?:https?:|data:|blob:)/i.test(ref)) {
                mdImageRefs.add(resolveRelativePath(norm.relPath, ref));
              }
            }
          } catch {
            /* ignore */
          }
        }
      }

      browserFilesRef.current = fileMap;

      for (const [relPath, f] of fileMap.entries()) {
        if (mdImageRefs.has(relPath)) continue;
        if (!/\.(?:md|markdown|txt|json|png|jpe?g|webp|docx?|pdf)$/i.test(relPath)) continue;
        const base = relPath.split('/').pop() || '';
        if (base.startsWith('.') || base.startsWith('~$')) continue;
        const fileHash = await sha256Hex(f);
        manifest.push({ relPath, fileHash, fileSize: f.size, mtimeMs: f.lastModified });
      }

      // 如果当前处于已暂停的 browser_upload 任务且选回了同文件夹，直接续传
      if (job && job.sourceMode === 'browser_upload' && (job.status === 'paused' || job.status === 'ready')) {
        notify(`已重新载入本地文件（${fileMap.size} 个），可点击「继续导入」从断点续传`);
        return;
      }

      const res = await scanBrowserBankFolder({
        folderName,
        skipPreviouslyImported: true,
        config: { subject, grade, difficulty },
        files: manifest,
      });
      setJob(res.job);
      setItems(res.items);
      if (res.visionCapability) setVisionCap(res.visionCapability);
      setScanMeta(res.scanMeta);
      void refreshRecent();
      if (!res.items.length) {
        notify('所选文件夹内未发现支持的题库文件', 'error');
      }
    } catch (e) {
      notify(`扫描文件夹失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setScanning(false);
    }
  };

  const updateConfig = async (patch: Partial<BankImportConfig>) => {
    if (!job) return;
    try {
      const res = await patchBankImportJob(job.id, { config: patch });
      setJob(res.job);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const toggleItemSelection = async (itemId: string) => {
    if (!job || job.status === 'running') return;
    const nextIds = items
      .filter((it) => (it.id === itemId ? !it.selected : it.selected))
      .map((it) => it.id);
    try {
      const res = await patchBankImportJob(job.id, { selectedItemIds: nextIds });
      setJob(res.job);
      setItems(res.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const toggleAllSelection = async (selectAll: boolean) => {
    if (!job || job.status === 'running') return;
    const nextIds = selectAll ? items.map((it) => it.id) : [];
    try {
      const res = await patchBankImportJob(job.id, { selectedItemIds: nextIds });
      setJob(res.job);
      setItems(res.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const runBrowserUploadLoop = async (targetJob: BankImportJob, targetItems: BankImportItem[]) => {
    const pending = targetItems.filter((it) => it.selected && it.status === 'pending');
    if (!pending.length) {
      notify('没有待处理的文件', 'info');
      return;
    }
    const missing = pending.filter((it) => !browserFilesRef.current.has(it.relPath));
    if (missing.length === pending.length) {
      notify('浏览器重启后需重新选择原文件夹以续传剩余文件', 'error');
      dirInputRef.current?.click();
      return;
    }

    const ac = new AbortController();
    browserRunAbortRef.current = ac;
    bankImportStore.setBrowserAbortHandler(() => ac.abort());
    setBrowserRunning(true);
    try {
      const started = await startBankImportJob(targetJob.id);
      let latestJob = started.job;
      setJob(latestJob);
      bankImportStore.syncJob(latestJob, null);
      for (const it of pending) {
        if (ac.signal.aborted) break;
        const file = browserFilesRef.current.get(it.relPath);
        if (!file) continue;

        const processingItem: BankImportItem = { ...it, status: 'processing' };
        setItems((prev) => prev.map((x) => (x.id === it.id ? processingItem : x)));
        bankImportStore.syncJob(latestJob, processingItem);

        let auxAssets: Record<string, string> | undefined;
        if (it.fileType === 'markdown') {
          try {
            const text = await file.text();
            const aux: Record<string, string> = {};
            for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?/g)) {
              const rawRef = m[1];
              if (!rawRef || /^(?:https?:|data:|blob:)/i.test(rawRef)) continue;
              const resolved = resolveRelativePath(it.relPath, rawRef);
              const imgFile = browserFilesRef.current.get(resolved);
              if (imgFile && imgFile.size <= 12_000_000) {
                const cleanKey = rawRef.split(/[?#]/)[0].replace(/^\.?\//, '');
                aux[cleanKey] = arrayBufferToBase64(await imgFile.arrayBuffer());
              }
            }
            if (Object.keys(aux).length) auxAssets = aux;
          } catch {
            /* ignore aux error */
          }
        }

        const contentBase64 = arrayBufferToBase64(await file.arrayBuffer());
        const res = await uploadBankImportItem(targetJob.id, { itemId: it.id, contentBase64, auxAssets }, ac.signal);
        latestJob = res.job;
        setItems((prev) => prev.map((x) => (x.id === res.item.id ? res.item : x)));
        setJob(res.job);
        bankImportStore.syncJob(res.job, null);
      }
      onSaved();
      void refreshRecent();
    } catch (e) {
      if ((e as { code?: string })?.code !== 'ABORTED') {
        showModelError({ task: '题库批量导入', error: e });
      }
      const fresh = await getBankImportJob(targetJob.id).catch(() => null);
      if (fresh) {
        setJob(fresh.job);
        setItems(fresh.items);
        bankImportStore.syncJob(fresh.job, null);
      }
    } finally {
      setBrowserRunning(false);
      browserRunAbortRef.current = null;
      bankImportStore.setBrowserAbortHandler(null);
    }
  };

  const handleStartOrResume = async () => {
    if (!job || busyAction) return;
    const pending = items.filter((it) => it.selected && it.status === 'pending');
    const needsAi = pending.some((it) => it.fileType !== 'json' || job.config.jsonAiEnrich);
    if (needsAi && !aiReady.ok) {
      return notify(`AI 暂不可用（${aiReady.reason || '未配置模型'}），请先配置模型`, 'error');
    }
    let activeJob = job;
    const pendingImageOrScanPdf = pending.filter(
      (it) => it.fileType === 'image' || (it.fileType === 'pdf' && activeJob.config.pdfVisionMode),
    );
    if (
      pendingImageOrScanPdf.length > 0 &&
      visionCap &&
      visionCap.configured &&
      !visionCap.supportsVision &&
      !activeJob.config.localOcrFallback
    ) {
      const options: { value: string; label: string; kind?: 'primary' | 'danger' }[] = [
        { value: 'settings', label: '去配置多模态识图模型（推荐，公式更准）', kind: 'primary' },
      ];
      if (visionCap.localOcrAvailable) {
        options.push({ value: 'ocr', label: '开启本机免费 OCR + 自动裁图兜底并继续' });
      }
      if (pendingImageOrScanPdf.length < pending.length) {
        options.push({ value: 'continue_text', label: '继续导入（图片暂标记失败，文字/Word 正常入库）' });
      }
      const choice = await askChoice({
        title: '当前识图模型为纯文本模型',
        message: `待导入队列包含 ${pendingImageOrScanPdf.length} 个图片/视觉 PDF 文件，但当前识图槽位（${visionCap.endpoint?.providerName} · ${visionCap.endpoint?.model}）不支持看图。建议在「模型设置 → Vision 槽位」绑定多模态模型，或开启本机 OCR + 自动裁图兜底。`,
        options,
      });
      if (!choice) return;
      if (choice === 'settings') {
        ui.openSettings('models');
        return;
      }
      if (choice === 'ocr') {
        try {
          const patched = await patchBankImportJob(activeJob.id, { config: { localOcrFallback: true } });
          activeJob = patched.job;
          setJob(patched.job);
        } catch (e) {
          notify(`开启本机 OCR 兜底失败：${e instanceof Error ? e.message : String(e)}`, 'error');
          return;
        }
      }
    }
    if (activeJob.sourceMode === 'browser_upload') {
      await runBrowserUploadLoop(activeJob, items);
      return;
    }
    setBusyAction(true);
    try {
      const res = await startBankImportJob(activeJob.id);
      setJob(res.job);
      bankImportStore.syncJob(res.job, null);
      notify('已开始后台 AI 编排导入，可随时暂停或关闭弹窗');
    } catch (e) {
      notify(`启动失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handlePause = async () => {
    if (!job || busyAction) return;
    setBusyAction(true);
    try {
      browserRunAbortRef.current?.abort();
      const res = await pauseBankImportJob(job.id);
      setJob(res.job);
      bankImportStore.syncJob(res.job, null);
      notify('已暂停并保存断点，随时可继续导入');
    } catch (e) {
      notify(`暂停失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRetryFailed = async (itemIds?: string[]) => {
    if (!job || busyAction) return;
    setBusyAction(true);
    try {
      const res = await retryBankImportFailed(job.id, {
        itemIds,
        autoStart: job.sourceMode === 'local_dir',
      });
      setJob(res.job);
      setItems(res.items);
      bankImportStore.syncJob(res.job, null);
      if (job.sourceMode === 'browser_upload' && res.resetCount > 0) {
        await runBrowserUploadLoop(res.job, res.items);
      } else if (res.resetCount > 0) {
        notify(`已重新排队 ${res.resetCount} 个文件`);
      }
    } catch (e) {
      notify(`重试失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCancelImport = async () => {
    if (!job || busyAction) return;
    let rollback = false;
    if (job.stats.importedQuestions > 0) {
      const choice = await askChoice({
        title: '取消此次题库导入',
        message: `当前已入库 ${job.stats.importedQuestions} 道题${job.stats.pendingFiles > 0 ? `，还有 ${job.stats.pendingFiles} 个文件未处理` : ''}。取消后如何处理已入库的题目？`,
        options: [
          { value: 'keep', label: '停止并保留已入库题目', kind: 'primary' },
          { value: 'rollback', label: '停止并撤回已入库题目', kind: 'danger' },
        ],
      });
      if (!choice) return;
      rollback = choice === 'rollback';
    } else {
      const ok = await askConfirm({
        title: '取消此次题库导入',
        message: `确定终止「${job.folderName}」的导入任务吗？`,
        confirmLabel: '确定取消导入',
        danger: true,
      });
      if (!ok) return;
    }

    setBusyAction(true);
    try {
      browserRunAbortRef.current?.abort();
      const res = await cancelBankImportJob(job.id, { rollback });
      setJob(res.job);
      setItems(res.items);
      bankImportStore.syncJob(res.job, null);
      onSaved();
      void refreshRecent();
      if (rollback) {
        notify(`已取消导入并撤回 ${res.deletedQuestions} 道题`);
      } else if (res.job.stats.importedQuestions > 0) {
        notify(`已取消剩余导入，已保留 ${res.job.stats.importedQuestions} 道已入库题目`);
      } else {
        notify('已取消此次导入任务');
      }
    } catch (e) {
      notify(`取消失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRollback = async () => {
    if (!job || busyAction) return;
    const ok = await askConfirm({
      title: '撤销整批导入',
      message: `将删除本批次已录入题库的 ${job.stats.importedQuestions} 道题目（以及仅本批次引用的配图），已放到白板或试卷中的副本不受影响。确定撤销吗？`,
      confirmLabel: '撤销本批入库',
      danger: true,
    });
    if (!ok) return;
    setBusyAction(true);
    try {
      browserRunAbortRef.current?.abort();
      const res = await rollbackBankImportJob(job.id);
      setJob(res.job);
      setItems(res.items);
      bankImportStore.syncJob(res.job, null);
      onSaved();
      void refreshRecent();
      notify(`已撤销本批导入：移除 ${res.deletedQuestions} 道题`);
    } catch (e) {
      notify(`撤销失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteJobRecord = async (jobId: string) => {
    try {
      await deleteBankImportJob(jobId);
      bankImportStore.onJobDeleted(jobId);
      if (job?.id === jobId) {
        setJob(null);
        setItems([]);
      }
      void refreshRecent();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const toggleExpandItem = async (it: BankImportItem) => {
    if (expandedItemId === it.id) {
      setExpandedItemId(null);
      return;
    }
    setExpandedItemId(it.id);
    if (!job || it.importedCount <= 0) return;
    setLoadingItemQ(it.id);
    try {
      const res = await listBankImportJobQuestions(job.id, it.relPath);
      setItemQuestions((prev) => ({ ...prev, [it.id]: res.items }));
    } catch {
      /* ignore */
    } finally {
      setLoadingItemQ(null);
    }
  };

  const typeCounts = useMemo(() => {
    const counts: Partial<Record<BankImportFileType, number>> = {};
    for (const it of items) counts[it.fileType] = (counts[it.fileType] ?? 0) + 1;
    return counts;
  }, [items]);

  const filteredItems = useMemo(() => {
    if (statusFilter === 'all') return items;
    return items.filter((it) => it.status === statusFilter);
  }, [items, statusFilter]);

  const resumableJobs = useMemo(
    () => recentJobs.filter((j) => j.status === 'running' || j.status === 'paused' || j.status === 'ready'),
    [recentJobs],
  );

  const isRunning = job?.status === 'running' || browserRunning;
  const activeCount = job ? Math.max(1, job.stats.selectedFiles - job.stats.skippedFiles) : 1;
  const finishedFiles = job ? job.stats.doneFiles + job.stats.failedFiles : 0;
  const progressPct = job
    ? job.stats.totalChunks > 0
      ? Math.min(100, Math.round((job.stats.doneChunks / job.stats.totalChunks) * 100))
      : Math.min(100, Math.round((finishedFiles / activeCount) * 100))
    : 0;

  return (
    <>
      <div className="bank-dialog-body">
        <input
          ref={dirInputRef}
          type="file"
          hidden
          multiple
          // eslint-disable-next-line @typescript-eslint/ban-ts-comment
          // @ts-ignore webkitdirectory is standard in Chromium / Safari / WebKit
          webkitdirectory=""
          onChange={(e) => {
            void handleBrowserDirSelected(e.target.files);
            e.target.value = '';
          }}
        />

        {/* 未选中具体任务时：显示断点续读入口 + 选择文件夹 */}
        {!job ? (
          <>
            {!loadingJobs && resumableJobs.length > 0 && (
              <section className="bank-section">
                <div className="bank-section-title">未完成的导入任务（支持断点续读）</div>
                <div className="bfi-resume-list">
                  {resumableJobs.slice(0, 3).map((rj) => (
                    <div key={rj.id} className="bfi-resume-card">
                      <div className="bfi-resume-icon">
                        <Icon name="folder" size={18} />
                      </div>
                      <div className="bfi-resume-info">
                        <b>{rj.folderName}</b>
                        <small>
                          {JOB_STATUS_LABEL[rj.status]} · 已完成 {rj.stats.doneFiles}/{rj.stats.selectedFiles} 文件 · 已入库 {rj.stats.importedQuestions} 题
                        </small>
                      </div>
                      <button type="button" className="btn-primary btn-sm" onClick={() => void openJob(rj.id)}>
                        {rj.status === 'running' ? '查看进度' : '继续导入'}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="移除任务记录（不影响已入库题目）"
                        onClick={() => void handleDeleteJobRecord(rj.id)}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="bank-section">
              <div className="bank-dropzone bfi-dropzone" onClick={() => !scanning && void handlePickNativeFolder()}>
                <div className="bank-empty-art">
                  <Icon name="folder" size={26} strokeWidth={1.5} />
                </div>
                <b>{scanning ? '正在递归扫描文件夹与计算指纹…' : '选择整理好的题库文件夹'}</b>
                <small>
                  自动递归读取 <b>Markdown / TXT / Word (.docx/.doc) / PDF / 试卷图片 / JSON</b>；
                  <br />
                  自动裁切并绑定题目配图、按目录生成章节标签、去重防重入、支持随时暂停与断点续读
                </small>
                <div className="bfi-pick-btns" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="btn-primary btn-sm" disabled={scanning} onClick={() => void handlePickNativeFolder()}>
                    <Icon name="folder" size={14} /> {desktop?.pickFolder ? '选择本地文件夹' : '选择文件夹'}
                  </button>
                  {desktop?.pickFolder && (
                    <button type="button" className="btn-plain btn-sm" disabled={scanning} onClick={() => dirInputRef.current?.click()}>
                      浏览器目录选择
                    </button>
                  )}
                  <button type="button" className="btn-ghost btn-sm" disabled={scanning} onClick={() => setShowPathInput((v) => !v)}>
                    手动输入路径
                  </button>
                </div>
              </div>

              {showPathInput && (
                <div className="bfi-path-row">
                  <input
                    className="field"
                    value={manualPath}
                    onChange={(e) => setManualPath(e.target.value)}
                    placeholder="输入本机文件夹绝对路径，如 /Users/you/题库/物理八年级"
                    onKeyDown={(e) => e.key === 'Enter' && void handleScanLocalPath(manualPath)}
                  />
                  <button type="button" className="btn-primary btn-sm" disabled={scanning || !manualPath.trim()} onClick={() => void handleScanLocalPath(manualPath)}>
                    扫描
                  </button>
                </div>
              )}

              {!aiReady.ok && (
                <div className="notice warn small">
                  AI 暂不可用（{aiReady.reason || '未配置模型'}）。仅 JSON 题库可直接导入，MD / Word / PDF / 图片需先在设置中配置模型。
                </div>
              )}
            </section>

            {recentJobs.filter((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled').length > 0 && (
              <section className="bank-section">
                <div className="bank-section-title">最近导入记录</div>
                <div className="bfi-history-list">
                  {recentJobs
                    .filter((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled')
                    .slice(0, 4)
                    .map((hj) => (
                      <div key={hj.id} className="bfi-history-row" onClick={() => void openJob(hj.id)}>
                        <Icon name="folder" size={14} />
                        <span className="bfi-history-name">{hj.folderName}</span>
                        <span className="muted small">
                          {hj.status === 'cancelled' ? '已取消 · ' : ''}
                          入库 {hj.stats.importedQuestions} 题
                          {hj.stats.failedFiles > 0 ? ` · 失败 ${hj.stats.failedFiles}` : ''}
                        </span>
                        <Icon name="chevronRight" size={14} />
                      </div>
                    ))}
                </div>
              </section>
            )}
          </>
        ) : (
          <>
            {/* 已选中任务：头部概览 + 进度 + 配置 + 文件列表 */}
            <section className="bank-section">
              <div className="bfi-job-head">
                <div className="bfi-job-title">
                  <Icon name="folder" size={18} />
                  <div>
                    <b>{job.folderName}</b>
                    <small className="muted">
                      {job.rootPath || '浏览器目录导入'} · {JOB_STATUS_LABEL[job.status]}
                    </small>
                  </div>
                </div>
                {!isRunning && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      setJob(null);
                      setItems([]);
                      setScanMeta(null);
                    }}
                  >
                    切换文件夹
                  </button>
                )}
              </div>

              {/* 进度条与统计 */}
              <div className="bfi-progress-card">
                <div className="bfi-progress-top">
                  <span>
                    {job.status === 'ready'
                      ? `待处理 ${job.stats.pendingFiles} 个文件（共 ${job.stats.totalFiles} 个）`
                      : `已完成 ${job.stats.doneFiles} / ${job.stats.selectedFiles} 个文件`}
                  </span>
                  <b>{job.status === 'ready' ? '准备就绪' : `${progressPct}%`}</b>
                </div>
                <div className="bfi-bar">
                  <div className={`bfi-bar-fill is-${job.status}`} style={{ width: `${job.status === 'ready' ? 0 : progressPct}%` }} />
                </div>
                <div className="bfi-stat-pills">
                  <span className="bfi-pill is-ok">已入库 {job.stats.importedQuestions} 题</span>
                  {job.stats.duplicateQuestions > 0 && <span className="bfi-pill">跳过重复 {job.stats.duplicateQuestions}</span>}
                  {job.stats.unreviewedQuestions > 0 && <span className="bfi-pill is-warn">待核对 {job.stats.unreviewedQuestions}</span>}
                  {job.stats.needsFigureQuestions > 0 && <span className="bfi-pill is-warn">待补图 {job.stats.needsFigureQuestions}</span>}
                  {job.stats.failedFiles > 0 && <span className="bfi-pill is-err">失败 {job.stats.failedFiles} 文件</span>}
                  {job.stats.skippedFiles > 0 && <span className="bfi-pill">跳过 {job.stats.skippedFiles} 文件</span>}
                </div>
              </div>

              {job.lastError && <div className="notice warn small">{job.lastError}</div>}

              {visionCap &&
                visionCap.configured &&
                !visionCap.supportsVision &&
                ((typeCounts.image ?? 0) > 0 || (typeCounts.pdf ?? 0) > 0) && (
                  <div className="bfi-vision-banner">
                    <div className="bfi-vision-banner-body">
                      <b>
                        当前识图槽位为纯文本模型（{visionCap.endpoint?.providerName} · {visionCap.endpoint?.model}）
                      </b>
                      <small>
                        图片与扫描版 PDF 无法直接交给纯文本模型识图（文字版 PDF 与 Word 文档中的配图仍会自动提取）。推荐在「模型设置 → Vision 槽位」额外绑定多模态识图模型（如 Qwen-VL / Gemini / 本机 Ollama VL），DeepSeek 继续负责文字推理。
                      </small>
                    </div>
                    <div className="bfi-vision-banner-actions">
                      <button type="button" className="btn-primary btn-sm" onClick={() => ui.openSettings('models')}>
                        去配置多模态识图模型
                      </button>
                      {visionCap.localOcrAvailable &&
                        !isRunning &&
                        (job.status === 'ready' || job.status === 'paused' || job.status === 'failed' || job.status === 'completed') && (
                          <Switch
                            size="sm"
                            checked={Boolean(job.config.localOcrFallback)}
                            onChange={(v) => void updateConfig({ localOcrFallback: v })}
                            label="开启本机免费 OCR + 自动裁图兜底（入库标待核对）"
                          />
                        )}
                    </div>
                  </div>
                )}

              {scanMeta && (
                <div className="bfi-scan-meta">
                  {(Object.entries(typeCounts) as [BankImportFileType, number][]).map(([ft, cnt]) => (
                    <span key={ft} className="bfi-type-chip">
                      {FILE_TYPE_LABEL[ft]} {cnt}
                    </span>
                  ))}
                  {scanMeta.previouslyImportedCount > 0 && (
                    <span className="bfi-type-chip is-accent">已自动跳过未改动历史文件 {scanMeta.previouslyImportedCount}</span>
                  )}
                  {scanMeta.embeddedImageCount > 0 && (
                    <span className="bfi-type-chip">Markdown 关联配图 {scanMeta.embeddedImageCount}</span>
                  )}
                </div>
              )}

              {/* 编排选项（仅未运行时可调） */}
              {!isRunning && (job.status === 'ready' || job.status === 'paused') && (
                <div className="bfi-opts-box">
                  <div className="bfi-opts-head" onClick={() => setShowAdvanced((v) => !v)}>
                    <span>AI 编排与去重设置</span>
                    <span className="muted small">
                      批次标签：#{job.config.batchTag || '无'} · 并发 {job.config.concurrency}
                    </span>
                    <span className="spacer" />
                    <span className="bank-link">{showAdvanced ? '收起' : '展开配置'}</span>
                  </div>
                  {showAdvanced && (
                    <div className="bfi-opts-grid">
                      <Switch
                        size="sm"
                        checked={job.config.autoTagFromPath}
                        onChange={(v) => void updateConfig({ autoTagFromPath: v })}
                        label="子目录名自动作为章节标签"
                      />
                      <Switch
                        size="sm"
                        checked={job.config.autoInferMetaFromPath}
                        onChange={(v) => void updateConfig({ autoInferMetaFromPath: v })}
                        label="从路径自动推断学科与学段"
                      />
                      <Switch
                        size="sm"
                        checked={job.config.preserveOriginalAnswer}
                        onChange={(v) => void updateConfig({ preserveOriginalAnswer: v })}
                        label="保留原题答案（缺答案时 AI 补解）"
                      />
                      <Switch
                        size="sm"
                        checked={job.config.deduplicate}
                        onChange={(v) => void updateConfig({ deduplicate: v })}
                        label="按内容指纹自动去重"
                      />
                      <Switch
                        size="sm"
                        checked={job.config.markSourceAnsweredReviewed}
                        onChange={(v) => void updateConfig({ markSourceAnsweredReviewed: v })}
                        label="原文件自带答案则标为已核对"
                      />
                      <Switch
                        size="sm"
                        checked={job.config.pdfVisionMode}
                        onChange={(v) => void updateConfig({ pdfVisionMode: v })}
                        label="PDF 强制按图片视觉识图（适合扫描卷）"
                      />
                      {visionCap?.localOcrAvailable && (
                        <Switch
                          size="sm"
                          checked={Boolean(job.config.localOcrFallback)}
                          onChange={(v) => void updateConfig({ localOcrFallback: v })}
                          label="纯文本模型启用本机 OCR + 自动裁图兜底"
                        />
                      )}
                      <div className="bank-field">
                        <span>批次标签</span>
                        <input
                          className="field"
                          value={job.config.batchTag}
                          maxLength={20}
                          onChange={(e) => setJob((cur) => (cur ? { ...cur, config: { ...cur.config, batchTag: e.target.value } } : cur))}
                          onBlur={(e) => void updateConfig({ batchTag: e.target.value.trim() })}
                          placeholder="如 期中真题批"
                        />
                      </div>
                      <div className="bank-field">
                        <span>并发文件数</span>
                        <SegGroup className="seg-sm" as="div">
                          {[1, 2, 3].map((n) => (
                            <button
                              key={n}
                              type="button"
                              className={job.config.concurrency === n ? 'is-on' : ''}
                              onClick={() => void updateConfig({ concurrency: n })}
                            >
                              {n} 路
                            </button>
                          ))}
                        </SegGroup>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 文件队列清单 */}
            <section className="bank-section">
              <div className="bfi-list-head">
                <SegGroup className="seg-sm" as="div">
                  {([
                    ['all', `全部 ${items.length}`],
                    ['pending', `待处理 ${job.stats.pendingFiles}`],
                    ['done', `已完成 ${job.stats.doneFiles}`],
                    ['failed', `失败 ${job.stats.failedFiles}`],
                    ['skipped', `跳过 ${job.stats.skippedFiles}`],
                  ] as const).map(([st, label]) => (
                    <button key={st} type="button" className={statusFilter === st ? 'is-on' : ''} onClick={() => setStatusFilter(st)}>
                      {label}
                    </button>
                  ))}
                </SegGroup>
                <span className="spacer" />
                {!isRunning && (job.status === 'ready' || job.status === 'paused') && (
                  <div className="bfi-sel-links">
                    <button type="button" className="bank-link" onClick={() => void toggleAllSelection(true)}>
                      全选
                    </button>
                    <button type="button" className="bank-link" onClick={() => void toggleAllSelection(false)}>
                      全不选
                    </button>
                  </div>
                )}
              </div>

              <div className="bfi-file-list">
                {filteredItems.length === 0 ? (
                  <div className="muted small" style={{ textAlign: 'center', padding: '20px 0' }}>
                    该筛选下没有文件
                  </div>
                ) : (
                  filteredItems.map((it) => {
                    const isExp = expandedItemId === it.id;
                    const qs = itemQuestions[it.id] ?? [];
                    const canToggle = !isRunning && it.status !== 'done' && it.status !== 'processing';
                    return (
                      <div key={it.id} className={`bfi-file-row is-${it.status}`}>
                        <div className="bfi-file-main">
                          <button
                            type="button"
                            className={`bank-check ${it.selected ? 'is-on' : ''}`}
                            disabled={!canToggle}
                            aria-label="选择此文件"
                            onClick={() => void toggleItemSelection(it.id)}
                          >
                            {it.selected && <Icon name="check" size={11} strokeWidth={2.6} />}
                          </button>
                          <span className={`bfi-ftype is-${it.fileType}`}>{FILE_TYPE_LABEL[it.fileType]}</span>
                          <div className="bfi-file-path" onClick={() => it.importedCount > 0 && void toggleExpandItem(it)}>
                            <span title={it.relPath}>{it.relPath}</span>
                            <small className="muted">
                              {formatSize(it.fileSize)}
                              {it.inferredMeta.tags?.length ? ` · #${it.inferredMeta.tags.slice(0, 2).join(' #')}` : ''}
                              {it.inferredMeta.alreadyImported && it.status === 'skipped' ? ' · 历史已导入' : ''}
                            </small>
                          </div>
                          <span className="bfi-file-status">
                            {it.status === 'processing' && <span className="spinner" />}
                            {it.status === 'processing' || (it.status === 'pending' && it.chunkDone > 0)
                              ? `${it.chunkDone}/${it.chunkTotal}${it.fileType === 'pdf' ? '页' : '块'}`
                              : it.status === 'done'
                                ? `入库 ${it.importedCount} 题${it.duplicateCount ? ` / 重复 ${it.duplicateCount}` : ''}`
                                : ITEM_STATUS_LABEL[it.status]}
                          </span>
                          {it.status === 'failed' && !isRunning && (
                            <button type="button" className="bank-link" onClick={() => void handleRetryFailed([it.id])}>
                              重试
                            </button>
                          )}
                          {it.importedCount > 0 && (
                            <button type="button" className="bank-link" onClick={() => void toggleExpandItem(it)}>
                              {isExp ? '收起' : '预览'}
                            </button>
                          )}
                        </div>
                        {it.errorMessage && <div className="bfi-file-err">{it.errorMessage}</div>}
                        {isExp && (
                          <div className="bfi-file-qs">
                            {loadingItemQ === it.id ? (
                              <span className="muted small">正在加载题目…</span>
                            ) : qs.length === 0 ? (
                              <span className="muted small">暂无已入库题目（可能已被撤销或全部跳过重复）</span>
                            ) : (
                              qs.slice(0, 12).map((q, idx) => (
                                <div key={q.id} className="bfi-q-preview-wrap">
                                  <div className="bfi-q-preview">
                                    <span className="bfi-q-idx">{idx + 1}.</span>
                                    <span className="bfi-q-type">{q.type}</span>
                                    <div className="bfi-q-stem">
                                      <MathText text={q.question.stem.slice(0, 140)} />
                                    </div>
                                    {q.question.figure?.image ? (
                                      <span className="badge ok-badge">已附图</span>
                                    ) : q.question.figure?.required ? (
                                      <span className="badge warn">待补图</span>
                                    ) : null}
                                    {q.reviewed ? <span className="status-dot ok" /> : <span className="badge pending">待核对</span>}
                                  </div>
                                  {q.question.figure?.image && (
                                    <div className="bfi-q-fig">
                                      <QuestionFigureView q={q.question} maxH={88} />
                                    </div>
                                  )}
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </>
        )}
      </div>

      {/* 弹窗底部操作栏 */}
      <div className="studio-foot">
        <div className="studio-actions bank-foot">
          {job && (isRunning || job.status === 'paused' || job.status === 'ready') ? (
            <button type="button" className="btn-ghost btn-sm" style={{ color: 'var(--danger)' }} disabled={busyAction} onClick={() => void handleCancelImport()}>
              取消导入
            </button>
          ) : job && job.stats.importedQuestions > 0 ? (
            <button type="button" className="btn-ghost btn-sm" style={{ color: 'var(--danger)' }} disabled={busyAction} onClick={() => void handleRollback()}>
              撤销本批入库
            </button>
          ) : null}
          <span className="spacer" />
          {!job ? (
            <button type="button" className="btn-ghost" onClick={onClose}>
              关闭
            </button>
          ) : isRunning ? (
            <>
              <button type="button" className="btn-plain" disabled={busyAction} onClick={() => void handlePause()}>
                <Icon name="pause" size={14} /> 暂停并保存断点
              </button>
              <button type="button" className="btn-primary" onClick={onClose}>
                后台继续运行
              </button>
            </>
          ) : (
            <>
              {job.status !== 'cancelled' && job.stats.failedFiles > 0 && (
                <button type="button" className="btn-plain" disabled={busyAction} onClick={() => void handleRetryFailed()}>
                  <Icon name="refresh" size={14} /> 重试失败 ({job.stats.failedFiles})
                </button>
              )}
              {job.stats.importedQuestions > 0 && onViewBatch && (
                <button
                  type="button"
                  className="btn-plain"
                  onClick={() => {
                    onViewBatch(job.id, job.config.batchTag || job.folderName);
                    onClose();
                  }}
                >
                  在题库中查看 ({job.stats.importedQuestions})
                </button>
              )}
              {job.status !== 'cancelled' && job.stats.pendingFiles > 0 ? (
                <button type="button" className="btn-primary" disabled={busyAction} onClick={() => void handleStartOrResume()}>
                  <Icon name="play" size={14} /> {job.status === 'paused' ? `继续导入 (剩 ${job.stats.pendingFiles} 文件)` : `开始 AI 编排导入 (${job.stats.pendingFiles} 文件)`}
                </button>
              ) : (
                <button type="button" className="btn-primary" onClick={onClose}>
                  完成
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
