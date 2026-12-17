// 题库抽屉：右侧滑出，沿用检查器抽屉的视觉语言（drawer / panel-title / src-card 风格）。
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { prefs, sessionBusy } from '../ai/genSession';
import { GRADES } from '../ai/GradeField';
import { normalizeKnowledgePoints } from '../ai/knowledge';
import { DIFFICULTIES, type Difficulty, type QuestionType } from '../ai/types';
import { screenToWorld } from '../board/camera';
import { store } from '../board/store';
import { useStore } from '../board/useStore';
import { CARD_WIDTH, estimateCardHeight } from '../cards/cardOps';
import { KpChips } from '../cards/KpChips';
import { QuestionFigureView } from '../figures/QuestionFigureView';
import { QUESTION_TYPES, SUBJECT_IDS, SUBJECTS, paramsForSubject, type SubjectId } from '../subjects/subjects';
import { SearchField, Select } from '../ui/controls';
import { askChoice, askConfirm } from '../ui/ChoiceDialog';
import { excerptMath } from '../ui/excerpt';
import { Icon } from '../ui/icons';
import { MathText } from '../ui/MathText';
import { SegGroup } from '../ui/Segmented';
import { ui, useUi } from '../ui/uiStore';
import {
  bulkPutBankQuestions,
  cancelBankImportJob,
  deleteBankQuestion,
  listBank,
} from './api';
import { addBankQuestionsToPaper, exportBankJson, generateFromBank, placeBankQuestionsOnBoard } from './bankOps';
import { BankEditDialog, type BankEditTab } from './BankEditDialog';
import { BankSmartDialog } from './BankSmartDialog';
import { bankImportProgressPct, bankImportStore, useBankImport } from './importStore';
import { buildSeedBankQuestions } from './seed';
import type { BankGenMode, BankOrigin, BankQuestion } from './types';

type Notify = (m: string, k?: 'info' | 'error') => void;

interface Props {
  aiReady: { ok: boolean; reason?: string };
  notify: Notify;
}

const TYPE_OPTS = [{ value: '' as const, label: '全部题型' }, ...QUESTION_TYPES.map((t) => ({ value: t, label: t }))];
const DIFF_OPTS = [{ value: '' as const, label: '全部难度' }, ...DIFFICULTIES.map((d) => ({ value: d, label: d }))];

interface BankDragState {
  items: BankQuestion[];
  ids: Set<string>;
  x: number;
  y: number;
  overBoard: boolean;
  worldAt: { x: number; y: number } | null;
  preview: { x: number; y: number; w: number; h: number } | null;
  boardWidth: number;
}

export function BankDrawer({ aiReady, notify }: Props) {
  const uiState = useUi();
  const open = uiState.bankOpen;
  const bankIntent = uiState.bankIntent;
  const boardSubject = useStore((s) => s.board.subject);
  const bankImport = useBankImport();
  const bgImportJob =
    bankImport.job && (bankImport.job.status === 'running' || bankImport.job.status === 'paused')
      ? bankImport.job
      : null;
  const [origin, setOrigin] = useState<BankOrigin | ''>('');
  const [subject, setSubject] = useState<SubjectId | ''>(boardSubject);
  const [grade, setGrade] = useState('');
  const [type, setType] = useState<QuestionType | ''>('');
  const [difficulty, setDifficulty] = useState<Difficulty | ''>('');
  const [kp, setKp] = useState('');
  const [tag, setTag] = useState('');
  const [batchFilter, setBatchFilter] = useState<{ id: string; label: string } | null>(null);
  const [reviewedOnly, setReviewedOnly] = useState(false);
  const [q, setQ] = useState('');

  const [items, setItems] = useState<BankQuestion[]>([]);
  const [total, setTotal] = useState(0);
  const [allKps, setAllKps] = useState<string[]>([]);
  const [allGrades, setAllGrades] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [editItem, setEditItem] = useState<BankQuestion | null | undefined>(undefined);
  const [editTab, setEditTab] = useState<BankEditTab | undefined>(undefined);
  const [editFolderJobId, setEditFolderJobId] = useState<string | undefined>(undefined);
  const [smartOpen, setSmartOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const justDraggedRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [dragState, setDragState] = useState<BankDragState | null>(null);

  const reload = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    try {
      const res = await listBank({
        origin: origin || undefined,
        subject,
        grade: grade || undefined,
        type,
        difficulty,
        kp: kp || undefined,
        tag: tag || undefined,
        batchId: batchFilter?.id || undefined,
        reviewedOnly,
        q: q.trim() || undefined,
        limit: 120,
      });
      setItems(res.items);
      setTotal(res.total);
      setAllKps(res.knowledgePoints);
      setAllGrades(res.grades ?? []);
      setSelected((s) => s.filter((id) => res.items.some((it) => it.id === id)));
    } catch (e) {
      notify(`读取题库失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, [open, origin, subject, grade, type, difficulty, kp, tag, batchFilter, reviewedOnly, q, notify]);

  useEffect(() => {
    if (!open) return;
    bankImportStore.markSeen();
    void bankImportStore.refresh();
  }, [open, editItem]);

  useEffect(() => {
    if (!open || bankImport.completedVersion === 0) return;
    void reload();
  }, [open, bankImport.completedVersion, reload]);

  useEffect(() => {
    if (!open || !bankIntent) return;
    if (bankIntent.kind === 'import') {
      setEditTab('folder');
      setEditFolderJobId(bankIntent.jobId);
      setEditItem(null);
    } else if (bankIntent.kind === 'batch') {
      setSubject('');
      setOrigin('');
      setGrade('');
      setType('');
      setDifficulty('');
      setKp('');
      setTag('');
      setReviewedOnly(false);
      setQ('');
      setBatchFilter({ id: bankIntent.batchId, label: bankIntent.label });
    }
    ui.consumeBankIntent();
  }, [open, bankIntent]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void reload(), 120);
    return () => clearTimeout(t);
  }, [open, reload]);

  useEffect(() => {
    if (!open) {
      dragCleanupRef.current?.();
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dragCleanupRef.current && editItem === undefined && !smartOpen && !document.querySelector('.ui-menu')) ui.setBankOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, editItem, smartOpen]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const startBoardDrag = useCallback(
    (targets: BankQuestion[], e: React.PointerEvent, fromHandle: boolean) => {
      if (!targets.length || ui.get().examOpen || store.board.tutorial) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (!fromHandle) {
        // 触屏仅从左侧拖拽把手发起，避免干扰题库列表的上下滑动
        if (e.pointerType === 'touch') return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea, select')) return;
      }
      e.preventDefault();
      if (fromHandle) e.stopPropagation();

      const sx = e.clientX;
      const sy = e.clientY;
      const ids = new Set(targets.map((t) => t.id));
      let started = false;
      let latest: BankDragState | null = null;

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKey, true);
        document.body.classList.remove('is-bank-dragging');
        dragCleanupRef.current = null;
        setDragState(null);
      };

      const computeState = (cx: number, cy: number): BankDragState => {
        const drawerRect = drawerRef.current?.getBoundingClientRect();
        const canvasRect = document.querySelector('.board-canvas')?.getBoundingClientRect();
        const boardWidth = drawerRect ? Math.max(0, drawerRect.left) : window.innerWidth;
        const topEl = document.elementFromPoint(cx, cy) as HTMLElement | null;
        const overBoard =
          !ui.get().examOpen &&
          !!canvasRect &&
          cx >= canvasRect.left &&
          cx < boardWidth &&
          cy >= canvasRect.top &&
          cy <= canvasRect.bottom &&
          !topEl?.closest('.bank-drawer, .choice-backdrop, .drawer');

        let worldAt: { x: number; y: number } | null = null;
        let preview: { x: number; y: number; w: number; h: number } | null = null;
        if (overBoard && canvasRect) {
          const vp = store.board.viewport;
          const world = screenToWorld(vp, { x: cx - canvasRect.left, y: cy - canvasRect.top });
          const wx = world.x - CARD_WIDTH / 2;
          const wy = world.y - 28;
          worldAt = { x: wx, y: wy };
          const rawH = estimateCardHeight(targets[0].question);
          const estH = Math.max(124, Math.min(rawH, ui.get().showAnswers ? 340 : 220));
          preview = {
            x: canvasRect.left + (wx - vp.x) * vp.zoom,
            y: canvasRect.top + (wy - vp.y) * vp.zoom,
            w: CARD_WIDTH * vp.zoom,
            h: estH * vp.zoom,
          };
        }
        return { items: targets, ids, x: cx, y: cy, overBoard, worldAt, preview, boardWidth };
      };

      const onMove = (ev: PointerEvent) => {
        if (!started && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        if (!started) {
          started = true;
          document.body.classList.add('is-bank-dragging');
          window.getSelection()?.removeAllRanges();
        }
        latest = computeState(ev.clientX, ev.clientY);
        setDragState(latest);
      };

      const onCancel = () => cleanup();

      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && started) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          cleanup();
        }
      };

      const onUp = () => {
        const snap = latest;
        const wasStarted = started;
        cleanup();
        if (wasStarted) {
          justDraggedRef.current = true;
          window.setTimeout(() => {
            justDraggedRef.current = false;
          }, 50);
          if (snap?.overBoard && snap.worldAt) {
            placeBankQuestionsOnBoard(targets, notify, snap.worldAt);
          }
        }
      };

      dragCleanupRef.current?.();
      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
    },
    [notify],
  );

  if (!open) return null;

  const filtering = !!(origin || grade || type || difficulty || kp || tag || batchFilter || reviewedOnly || q.trim());
  const clearFilters = () => {
    setOrigin('');
    setGrade('');
    setType('');
    setDifficulty('');
    setKp('');
    setTag('');
    setBatchFilter(null);
    setReviewedOnly(false);
    setQ('');
  };
  const toggleSel = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const toggleExp = (id: string) => {
    if (justDraggedRef.current) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const selItems = items.filter((it) => selected.includes(it.id));
  const allSelected = items.length > 0 && selItems.length === items.length;

  const runAiFromBank = (targets: BankQuestion[], mode: BankGenMode) => {
    if (!aiReady.ok) return notify(`AI 不可用${aiReady.reason ? `：${aiReady.reason}` : ''}`, 'error');
    if (sessionBusy()) return notify('还有未处理的草稿或进行中的出题：先保留或丢弃', 'error');
    const base = paramsForSubject(prefs.params(), targets[0]?.subject ?? boardSubject);
    const params = {
      ...base,
      grade: targets[0]?.grade || base.grade,
      type: targets[0]?.type ?? base.type,
      types: [targets[0]?.type ?? base.type],
      difficulty: targets[0]?.difficulty ?? base.difficulty,
      count: mode === 'synthesis' ? 1 : Math.min(2, base.count),
    };
    if (generateFromBank(targets, mode, params, '', notify)) {
      ui.setBankOpen(false);
      notify(`正在基于 ${targets.length} 道题库母题生成新题…`);
    }
  };

  const handleSeed = async () => {
    try {
      const r = await bulkPutBankQuestions(buildSeedBankQuestions());
      notify(`已载入 ${r.added + r.updated} 道数理化示例母题`);
      setSubject('');
      clearFilters();
    } catch (e) {
      notify(`载入示例失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const handleDelete = async (it: BankQuestion) => {
    const ok = await askConfirm({
      title: '从题库删除',
      message: '确定从题库删除这道题吗？已放到白板或试卷里的题不受影响。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteBankQuestion(it.id);
      notify('已从题库删除');
      void reload();
    } catch (e) {
      notify(`删除失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const handleCancelBgImport = async () => {
    if (!bgImportJob) return;
    let rollback = false;
    if (bgImportJob.stats.importedQuestions > 0) {
      const choice = await askChoice({
        title: '取消此次题库导入',
        message: `「${bgImportJob.folderName}」已入库 ${bgImportJob.stats.importedQuestions} 道题。取消后如何处理已入库的题目？`,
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
        message: `确定终止「${bgImportJob.folderName}」的导入任务吗？`,
        confirmLabel: '确定取消导入',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const res = await cancelBankImportJob(bgImportJob.id, { rollback });
      bankImportStore.syncJob(res.job, null);
      void reload();
      notify(
        rollback
          ? `已取消导入并撤回 ${res.deletedQuestions} 道题`
          : res.job.stats.importedQuestions > 0
            ? `已取消剩余导入，已保留 ${res.job.stats.importedQuestions} 道题`
            : '已取消导入任务',
      );
    } catch (e) {
      notify(`取消失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const kpOpts = [{ value: '', label: '全部知识点' }, ...allKps.map((p) => ({ value: p, label: p }))];
  const existingGradeSet = new Set(allGrades);
  const gradeOpts = [
    { value: '', label: '全部年级' },
    ...allGrades.map((g) => ({ value: g, label: g, hint: '已有' })),
    ...GRADES.filter((g) => !existingGradeSet.has(g)).map((g) => ({ value: g, label: g })),
  ];

  return (
    <>
      <aside ref={drawerRef} className="drawer side-right bank-drawer" role="dialog" aria-label="题库">
        <header className="drawer-head">
          <div className="panel-title">
            <Icon name="bank" size={17} />
            题库
            {loaded && <span className="count-pill">{total}</span>}
          </div>
          <span className="spacer" />
          <button
            type="button"
            className="btn-primary btn-sm bank-head-import"
            onClick={() => {
              setEditTab(undefined);
              setEditFolderJobId(undefined);
              setEditItem(null);
            }}
            title="图片识别、文件夹批量 AI 导入或手动录入题目"
          >
            <Icon name="plus" size={14} strokeWidth={2.2} /> 录入题目
          </button>
          <button type="button" className="icon-btn" title="导出当前筛选结果（JSON）" aria-label="导出题库" disabled={!items.length} onClick={() => exportBankJson(items)}>
            <Icon name="download" size={16} />
          </button>
          <button type="button" className="tb-btn" aria-label="关闭" title="关闭（Esc）" onClick={() => ui.setBankOpen(false)}>
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="bank-top">
          {bgImportJob && (
            <div className={`bfi-drawer-banner is-${bgImportJob.status}`}>
              <div className="bfi-drawer-banner-row">
                {bgImportJob.status === 'running' ? <span className="spinner" /> : <Icon name="folder" size={15} />}
                <div className="bfi-drawer-banner-text">
                  <b>
                    {bgImportJob.status === 'running' ? '文件夹导入中：' : '导入已暂停：'}
                    {bgImportJob.folderName}
                  </b>
                  <small>
                    {bgImportJob.stats.doneFiles}/{bgImportJob.stats.selectedFiles} 文件 · 已入库 {bgImportJob.stats.importedQuestions} 题
                  </small>
                </div>
                {bgImportJob.status === 'running' ? (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={bankImport.busy}
                    onClick={() => void bankImportStore.pause(bgImportJob.id)}
                  >
                    暂停
                  </button>
                ) : (
                  bgImportJob.sourceMode === 'local_dir' && (
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      disabled={bankImport.busy}
                      onClick={() => void bankImportStore.resume(bgImportJob.id)}
                    >
                      继续
                    </button>
                  )
                )}
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  style={{ color: 'var(--danger)' }}
                  onClick={() => void handleCancelBgImport()}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="bank-link"
                  onClick={() => {
                    setEditTab('folder');
                    setEditFolderJobId(bgImportJob.id);
                    setEditItem(null);
                  }}
                >
                  详情
                </button>
              </div>
              <div className="bfi-bar is-thin">
                <div
                  className={`bfi-bar-fill is-${bgImportJob.status}`}
                  style={{ width: `${bankImportProgressPct(bgImportJob)}%` }}
                />
              </div>
            </div>
          )}

          <div className="bank-cta-grid">
            <button
              type="button"
              className="bank-cta is-import"
              onClick={() => {
                setEditTab(undefined);
                setEditFolderJobId(undefined);
                setEditItem(null);
              }}
            >
              <span className="bank-cta-icon is-import">
                <Icon name="folder" size={17} />
              </span>
              <span className="bank-cta-text">
                <b>录入 / 批量导入</b>
                <small>拍照识图 · 文件夹导卷 · 手动</small>
              </span>
            </button>

            <button type="button" className="bank-cta is-ai" onClick={() => setSmartOpen(true)}>
              <span className="bank-cta-icon">
                <Icon name="spark" size={17} />
              </span>
              <span className="bank-cta-text">
                <b>AI 抽题 / 补题</b>
                <small>按知识点挑原题 · 缺题 AI 补齐</small>
              </span>
            </button>
          </div>

          <SegGroup className="bank-subjects" as="div" role="tablist" aria-label="题目归属">
            {([
              ['', '全部来源'],
              ['own', '我的题'],
              ['ai', 'AI 生成'],
            ] as const).map(([v, label]) => (
              <button key={v || 'all'} type="button" role="tab" aria-selected={origin === v} className={origin === v ? 'is-on' : ''} onClick={() => setOrigin(v)}>
                {label}
              </button>
            ))}
          </SegGroup>

          <SegGroup className="bank-subjects" as="div" role="radiogroup" aria-label="学科">
            {(['', ...SUBJECT_IDS] as const).map((id) => (
              <button key={id || 'all'} type="button" role="radio" aria-checked={subject === id} className={subject === id ? 'is-on' : ''} onClick={() => setSubject(id)}>
                {id ? SUBJECTS[id].label : '全部'}
              </button>
            ))}
          </SegGroup>

          <SearchField ariaLabel="搜索题库" value={q} onChange={setQ} placeholder="搜索题干、知识点、标签" />

          <div className="bank-filter-row">
            <Select ariaLabel="年级" size="sm" value={grade} options={gradeOpts} onChange={setGrade} className={grade ? 'is-filtering' : ''} />
            <Select ariaLabel="题型" size="sm" value={type} options={TYPE_OPTS} onChange={setType} className={type ? 'is-filtering' : ''} />
            <Select ariaLabel="难度" size="sm" value={difficulty} options={DIFF_OPTS} onChange={setDifficulty} className={difficulty ? 'is-filtering' : ''} />
            {allKps.length > 0 && <Select ariaLabel="知识点" size="sm" value={kp} options={kpOpts} onChange={setKp} minMenuWidth={200} className={kp ? 'is-filtering' : ''} />}
            <button type="button" className={`bank-toggle ${reviewedOnly ? 'is-on' : ''}`} aria-pressed={reviewedOnly} onClick={() => setReviewedOnly((v) => !v)}>
              {reviewedOnly && <Icon name="check" size={13} strokeWidth={2.2} />}
              仅已核对
            </button>
          </div>

          {(tag || batchFilter || filtering) && (
            <div className="bank-active">
              {batchFilter && (
                <button type="button" className="bank-tag is-active" onClick={() => setBatchFilter(null)} title="移除批次筛选">
                  批次：{batchFilter.label} <Icon name="close" size={11} />
                </button>
              )}
              {tag && (
                <button type="button" className="bank-tag is-active" onClick={() => setTag('')} title="移除标签筛选">
                  #{tag} <Icon name="close" size={11} />
                </button>
              )}
              <span className="spacer" />
              <button type="button" className="bank-link" onClick={clearFilters}>
                清除筛选
              </button>
            </div>
          )}
        </div>

        {items.length > 0 && (
          <div className="bank-listbar">
            <button type="button" className={`bank-check ${allSelected ? 'is-on' : selItems.length ? 'is-mixed' : ''}`} aria-label={allSelected ? '取消全选' : '全选'} onClick={() => setSelected(allSelected ? [] : items.map((it) => it.id))}>
              {allSelected ? <Icon name="check" size={12} strokeWidth={2.6} /> : selItems.length ? <span className="bank-check-dash" /> : null}
            </button>
            <span>{filtering || subject ? `筛选出 ${total} 题` : `共 ${total} 题`}</span>
            {loading && <span className="spinner" />}
            {!uiState.examOpen && <span className="bank-drag-tip">可拖到左侧白板</span>}
          </div>
        )}

        <div className="bank-list">
          {!loaded ? (
            <div className="bank-state">
              <span className="spinner" /> 正在读取题库…
            </div>
          ) : !items.length ? (
            filtering || subject ? (
              <div className="bank-state">
                <p>没有符合条件的题目</p>
                <button type="button" className="btn-plain btn-sm" onClick={() => (filtering ? clearFilters() : setSubject(''))}>
                  {filtering ? '清除筛选' : '查看全部学科'}
                </button>
              </div>
            ) : (
              <div className="bank-empty">
                <div className="bank-empty-art">
                  <Icon name="bank" size={30} strokeWidth={1.4} />
                </div>
                <h4>题库还是空的</h4>
                <p>
                  在白板上右键题卡选「收入题库」，好题就会沉淀到这里；
                  <br />
                  之后 AI 出题时可以参照这些母题的风格和难度。
                </p>
                <div className="bank-empty-actions">
                  <button type="button" className="btn-primary btn-sm" onClick={() => void handleSeed()}>
                    载入 6 道示例母题
                  </button>
                  <button type="button" className="btn-plain btn-sm" onClick={() => setEditItem(null)}>
                    手动录入 / 导入
                  </button>
                </div>
              </div>
            )
          ) : (
            items.map((it) => {
              const isSel = selected.includes(it.id);
              const isExp = expanded.has(it.id);
              const isDraggingCard = dragState?.ids.has(it.id) ?? false;
              const dragTargets = isSel && selItems.length > 1 ? selItems : [it];
              const points = normalizeKnowledgePoints(it.question.knowledgePoints);
              return (
                <article
                  key={it.id}
                  className={`bank-card ${isSel ? 'is-selected' : ''} ${!uiState.examOpen ? 'is-draggable' : ''} ${isDraggingCard ? 'is-dragging' : ''}`}
                  onPointerDown={(e) => startBoardDrag(dragTargets, e, false)}
                >
                  <div className="bank-card-meta">
                    {!uiState.examOpen && (
                      <span
                        className="bank-drag-handle"
                        title={isSel && selItems.length > 1 ? `按住将已选 ${selItems.length} 道题拖到左侧白板` : '按住拖到左侧白板'}
                        aria-hidden="true"
                        onPointerDown={(e) => startBoardDrag(dragTargets, e, true)}
                      >
                        <Icon name="grip" size={14} />
                      </span>
                    )}
                    <button type="button" className={`bank-check ${isSel ? 'is-on' : ''}`} aria-pressed={isSel} aria-label="选择这道题" onClick={() => toggleSel(it.id)}>
                      {isSel && <Icon name="check" size={12} strokeWidth={2.6} />}
                    </button>
                    <span className="bank-subj" data-subject={it.subject}>
                      {SUBJECTS[it.subject]?.label ?? it.subject}
                    </span>
                    <span className={`bank-origin ${it.origin === 'ai' ? 'is-ai' : 'is-own'}`} title={it.origin === 'ai' ? 'AI 生成的题目' : it.source?.origin === 'image' ? '老师上传图片识别录入' : '老师录入的自有题目'}>
                      {it.origin === 'ai' ? 'AI' : '我的'}
                    </span>
                    <span className="bank-meta-text">
                      {it.type}
                      <span className="dot-sep"> · </span>
                      {it.difficulty}
                      {it.grade && (
                        <>
                          <span className="dot-sep"> · </span>
                          {it.grade}
                        </>
                      )}
                    </span>
                    <span className="spacer" />
                    {it.usageCount > 0 && <span className="bank-usage" title="被放上白板、入卷或作为 AI 母题的次数">用过 {it.usageCount} 次</span>}
                    {it.reviewed ? <span className="status-dot ok" title="答案已核对" /> : <span className="badge pending">待审核</span>}
                  </div>

                  <div className={`bank-stem ${isExp ? 'is-open' : ''}`} onClick={() => toggleExp(it.id)}>
                    <MathText text={it.question.stem} />
                  </div>

                  {(it.question.figure?.image || it.question.figure?.required) && (
                    <div className="bank-fig" onClick={() => toggleExp(it.id)}>
                      <QuestionFigureView q={it.question} maxH={isExp ? 220 : 128} />
                    </div>
                  )}

                  {it.question.options.length > 0 && (
                    <div className={`bank-opts ${it.question.options.some((o) => o.text.length > 14) ? 'is-col' : ''}`}>
                      {it.question.options.map((o) => (
                        <div key={o.label} className="bank-opt">
                          <b>{o.label}</b>
                          <MathText as="span" text={o.text} />
                        </div>
                      ))}
                    </div>
                  )}

                  {(points.length > 0 || it.tags.length > 0) && (
                    <div className="bank-chips">
                      <KpChips points={points} max={4} budget={40} active={kp || null} onPick={(p) => setKp(p === kp ? '' : p)} />
                      {it.tags.slice(0, 3).map((t) => (
                        <button key={t} type="button" className={`bank-tag ${tag === t ? 'is-active' : ''}`} onClick={() => setTag(t === tag ? '' : t)}>
                          #{t}
                        </button>
                      ))}
                    </div>
                  )}

                  {isExp && (
                    <div className="bank-ans">
                      <div className="bank-ans-row">
                        <span className="bank-ans-label">答案</span>
                        <MathText as="span" text={it.question.answer} />
                      </div>
                      <div className="bank-ans-row">
                        <span className="bank-ans-label">解析</span>
                        <MathText text={it.question.explanation} />
                      </div>
                    </div>
                  )}

                  <div className="bank-actions">
                    <button type="button" className={`bank-act ${isExp ? 'is-on' : ''}`} onClick={() => toggleExp(it.id)}>
                      <Icon name="eye" size={14} /> {isExp ? '收起' : '答案'}
                    </button>
                    <button type="button" className="bank-act" onClick={() => placeBankQuestionsOnBoard([it], notify)} title="把原题放到当前白板">
                      上白板
                    </button>
                    <button type="button" className="bank-act" onClick={() => void addBankQuestionsToPaper([it], notify)} title="加入当前试卷">
                      入卷
                    </button>
                    <button type="button" className="bank-act is-ai" disabled={!aiReady.ok} title={aiReady.ok ? '以这道题为母题，让 AI 出变式题' : aiReady.reason} onClick={() => runAiFromBank([it], 'variant')}>
                      <Icon name="spark" size={13} /> 出变式
                    </button>
                    <span className="spacer" />
                    <span className="bank-quiet">
                      <button type="button" className="icon-btn" title="编辑" aria-label="编辑" onClick={() => setEditItem(it)}>
                        <Icon name="edit" size={15} />
                      </button>
                      <button type="button" className="icon-btn is-danger" title="删除" aria-label="删除" onClick={() => void handleDelete(it)}>
                        <Icon name="trash" size={15} />
                      </button>
                    </span>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {selItems.length > 0 && (
          <footer className="drawer-foot bank-selbar">
            <span
              className={`bank-selbar-count ${!uiState.examOpen ? 'is-draggable' : ''}`}
              title={!uiState.examOpen ? `按住将已选 ${selItems.length} 道题拖到左侧白板` : undefined}
              onPointerDown={(e) => startBoardDrag(selItems, e, true)}
            >
              {!uiState.examOpen && <Icon name="grip" size={13} />}
              已选 <b>{selItems.length}</b> 题
            </span>
            <button type="button" className="bank-link" onClick={() => setSelected([])}>
              取消
            </button>
            <span className="spacer" />
            <button type="button" className="btn-plain btn-sm" onClick={() => placeBankQuestionsOnBoard(selItems, notify)}>
              上白板
            </button>
            <button type="button" className="btn-plain btn-sm" onClick={() => void addBankQuestionsToPaper(selItems, notify)}>
              入卷
            </button>
            <button type="button" className="btn-primary btn-sm" disabled={!aiReady.ok} title={aiReady.reason} onClick={() => runAiFromBank(selItems, selItems.length >= 2 ? 'synthesis' : 'variant')}>
              <Icon name="spark" size={14} /> {selItems.length >= 2 ? '融合成综合题' : '出变式'}
            </button>
          </footer>
        )}
      </aside>

      {editItem !== undefined && (
        <BankEditDialog
          initial={editItem}
          initialTab={editTab}
          initialFolderJobId={editFolderJobId}
          defaultSubject={subject || boardSubject}
          defaultGrade={prefs.params().grade}
          aiReady={aiReady}
          onSaved={() => {
            void reload();
            void bankImportStore.refresh();
          }}
          onViewBatch={(batchId, label) => {
            setSubject('');
            setOrigin('');
            setGrade('');
            setType('');
            setDifficulty('');
            setKp('');
            setTag('');
            setReviewedOnly(false);
            setQ('');
            setBatchFilter({ id: batchId, label });
          }}
          onClose={() => {
            setEditItem(undefined);
            setEditTab(undefined);
            setEditFolderJobId(undefined);
            void bankImportStore.refresh();
          }}
          notify={notify}
        />
      )}
      {smartOpen && <BankSmartDialog aiReady={aiReady} onDone={() => void reload()} onClose={() => setSmartOpen(false)} notify={notify} />}
      {dragState &&
        createPortal(
          <>
            {dragState.boardWidth > 40 && (
              <div
                className={`bank-board-dropzone ${dragState.overBoard ? 'is-over' : ''}`}
                style={{ width: dragState.boardWidth }}
                aria-hidden="true"
              >
                {!dragState.overBoard && (
                  <div className="bank-board-drop-badge">
                    <Icon name="plus" size={14} /> 拖到左侧白板松手即可放置
                  </div>
                )}
              </div>
            )}
            {dragState.overBoard && dragState.preview ? (
              <div
                className={`bank-drop-preview ${dragState.items.length > 1 ? 'is-stack' : ''}`}
                style={{
                  left: dragState.preview.x,
                  top: dragState.preview.y,
                  width: dragState.preview.w,
                  height: dragState.preview.h,
                }}
                aria-hidden="true"
              >
                <div className="bank-drop-preview-head">
                  <span className="bank-subj" data-subject={dragState.items[0].subject}>
                    {SUBJECTS[dragState.items[0].subject]?.label ?? dragState.items[0].subject}
                  </span>
                  <span className="bank-drop-preview-type">{dragState.items[0].type}</span>
                  <span className="spacer" />
                  <span className="bank-drop-preview-hint">
                    {dragState.items.length > 1 ? `松手放置 ${dragState.items.length} 道题` : '松手放到此处'}
                  </span>
                </div>
                <div className="bank-drop-preview-stem">
                  <MathText text={excerptMath(dragState.items[0].question.stem, 90)} />
                </div>
              </div>
            ) : (
              <div
                className="bank-drag-ghost"
                style={{ left: dragState.x + 14, top: dragState.y + 12 }}
                aria-hidden="true"
              >
                <Icon name="grip" size={13} />
                <span>
                  {dragState.items.length > 1
                    ? `拖动 ${dragState.items.length} 道题到左侧白板`
                    : excerptMath(dragState.items[0].question.stem, 24).replace(/\$/g, '') || '拖动题目到左侧白板'}
                </span>
              </div>
            )}
          </>,
          document.body,
        )}
    </>
  );
}
