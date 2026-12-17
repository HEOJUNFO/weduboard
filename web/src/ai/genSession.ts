// 出题会话：一次「圈选 → 识别 → 生成 → 草稿 → 保留」或「基于某题继续出题」的全部状态与动作。
// 原来写在 AiPanel / BranchPanel 组件里的逻辑搬到这里，供白板上的出题浮条、画布核对 chip、草稿题卡、
// 检查器（详细设置/逐题审核）共用同一份状态。只在内存中：不进撤销栈、不写自动保存。
//
// 保持不变的原则（PLAN.md）：
// - 只发送选区快照；发送前可预览与遮挡；首次使用必须显式确认隐私提示（privacyAck）。
// - 手绘图形「看起来」的属性默认不采用；「全部按默认继续」也不采用。
// - 失败不丢已确认的识别结果与参数，重试从失败阶段开始；取消即中止上游调用并保留已生成的题。
// - 草稿保留后：未勾选「我已核对答案」的一律「待审核」。
import { useSyncExternalStore } from 'react';
import { store } from '../board/store';
import { live } from '../board/live';
import { paramsForSubject, SUBJECTS, subjectFromText, subjectOf } from '../subjects/subjects';
import { elementsBBox } from '../board/geometry';
import type { BBox, Highlight } from '../board/types';
import { uid } from '../lib/id';
import { db } from '../persistence/storage';
import { estimateCardHeight, makeCardsAt } from '../cards/cardOps';
import { cardBox, cardBoxes, inkBoxes, placeNew } from '../cards/arrange';
import { ANCHOR_GAP, placeColumn, unionBox } from '../cards/layout';
import { figureContextOf, knowledgeFrame, type ComposeRequest } from './compose';
import type { ComposeMeta } from '../cards/types';
import { SLOT_H, stack, type Box } from '../cards/layout';
import { measuredHeight } from '../cards/heights';
import type { BranchSource, SourceRef } from '../cards/types';
import { revealCard, setCollapsed } from '../cards/collapse';
import { avoidStemsFor, branchGen, branchParams, branchRequestOf, childQuestion, snapshotSource } from '../cards/branch';
import { buildIndex, depthOf } from '../cards/tree';
import { assetDataUrl } from '../figures/figureAssets';
import { figureState, landQuestion } from '../figures/model';
import { materializeAutoFigure } from '../figures/ai/autoAttach';
import { TUTORIAL_PARAMS } from '../tutorial/script';
import { ApiFailure, cancelJob, generateStream, recognize, setAccessCode, type GenerateInput } from './api';
import { showModelError } from '../ui/ModelErrorDialog';
import { draftFromRecognition, type ConfirmDraft } from './ConfirmStep';
import { DEFAULT_PARAMS } from './ParamsStep';
import { DEMO_QUESTIONS } from './demo';
import { checkExtra, normalizeExtra } from './extra';
import { describeSpec, findSourceFigure } from '../figures/ai/boardFigure';
import { buildSnapshot, canvasToDataUrl, composeSnapshot, hashString, type MaskRect, type Snapshot } from './snapshot';
import { autoIngestKnowledge } from '../knowledge/knowledgeStore';
import type { ConfirmedUnderstanding, GenParams, Question, Recognition } from './types';
import {
  batchSummary,
  discardDraft,
  estimateDraftHeight,
  keepPlan,
  markAllReviewed,
  replaceDraft,
  type DraftItem,
} from './drafts';

export type Stage = 'previewing' | 'recognizing' | 'confirming' | 'configuring' | 'generating' | 'reviewing' | 'failed' | 'cancelled';

/** 演示教程脚本：识别与出题都用本地预置数据推进，绝不发起网络请求。 */
export interface TutorialScript {
  banner: string;
  recognize: (s: Snapshot) => Recognition;
  questions: (s: Snapshot, p: GenParams) => Question[] | string;
}

export interface SessionDraft extends DraftItem {
  batchId: string;
  /** 用户在生成/草稿阶段手动拖动过，避免被自动重排拉回原位 */
  moved?: boolean;
}

export interface SessionSlot extends Box {
  id?: string;
  moved?: boolean;
}

export const slotLiveKey = (sessionId: string, slotId: string) => `draft-slot:${sessionId}:${slotId}`;

interface BatchMeta {
  params: GenParams;
  /** 子题：生成当时冻结的父题源快照 */
  from?: BranchSource;
}

export type Origin =
  | { kind: 'board'; elementIds: string[]; snapshot: Snapshot; bbox: BBox }
  | { kind: 'branch'; cardId: string; figCond: string; sendFigure: boolean }
  /** 按知识点出题 / 综合题：没有板书原题。anchor 是落点参照（综合题 = 来源题的包围盒；按知识点 = 「知识点」框） */
  | { kind: 'compose'; req: ComposeRequest; cardIds: string[]; sourceKeys: string[]; labels: string[]; anchor: BBox; frame?: Box; bankRefs?: { ids?: string[]; autoMatch?: boolean } }
  /** 从题库出题（变式 / 综合 / 仿写） */
  | { kind: 'bank'; ids: string[]; mode: 'variant' | 'synthesis' | 'style'; labels: string[]; anchor: BBox; frame?: Box };

export interface SessionState {
  id: string;
  origin: Origin;
  tutorial?: TutorialScript;
  stage: Stage;
  failedAt: Stage | null;
  error: { code: string; message: string } | null;
  masks: MaskRect[];
  recognition: Recognition | null;
  confirm: ConfirmDraft | null;
  params: GenParams;
  extra: string;
  drafts: SessionDraft[];
  progress: string;
  /** 当前这次生成还没出来的题数（草稿列里显示占位） */
  /** 本次生成中尚未出结果的题的落点（世界坐标）。生成一开始就算好：连线与占位卡先出现在这里，结果按顺序原位替换 */
  slots: SessionSlot[];
  /** 占位属于哪一批 */
  slotBatch: string | null;
  batches: Record<string, BatchMeta>;
}

type Notify = (m: string, k?: 'info' | 'error') => void;
type Gate = () => { ok: boolean; reason?: string; kind?: string };

// ---------- 偏好（localStorage，与 useLocal 同一前缀） ----------
function readPref<T>(key: string, d: T): T {
  try {
    const raw = localStorage.getItem(`wb:${key}`);
    return raw == null ? d : (JSON.parse(raw) as T);
  } catch {
    return d;
  }
}
function writePref(key: string, v: unknown) {
  try {
    localStorage.setItem(`wb:${key}`, JSON.stringify(v));
  } catch {
    /* 隐私模式 */
  }
}

export const prefs = {
  /** 上次的出题参数，按当前板书的学科调整（学科名、可用题型、物理的 g） */
  params: () => paramsForSubject({ ...DEFAULT_PARAMS, ...readPref<Partial<GenParams>>('genParams', {}) } as GenParams, store.board.subject),
  privacyAck: () => readPref('privacyAck', false),
  /** true：识别后总是先停下来让老师核对（默认 false：无不确定项就直接生成） */
  reviewRecognition: () => readPref('reviewRecognition', false),
  setReviewRecognition: (v: boolean) => {
    writePref('reviewRecognition', v);
    emit();
  },
};

// ---------- 状态 ----------
let state: SessionState | null = null;
let tutAck = false;
let version = 0;
const listeners = new Set<() => void>();
let notify: Notify = () => undefined;
let gate: Gate = () => ({ ok: false, reason: 'AI 服务不可用' });
let refreshHealth: () => void = () => undefined;
let abort: AbortController | null = null;
let jobId: string | null = null;
let sent: { image: string; hash: string; masksKey: string } | null = null;
const timers: number[] = [];

function emit() {
  version++;
  syncHighlights();
  for (const l of listeners) l();
}
function set(patch: Partial<SessionState>) {
  if (!state) return;
  state = { ...state, ...patch };
  emit();
}
function setDrafts(fn: (d: SessionDraft[]) => SessionDraft[]) {
  if (!state) return;
  state = { ...state, drafts: fn(state.drafts) };
  emit();
}

export function configureSession(o: { notify: Notify; gate: Gate; refreshHealth: () => void }) {
  notify = o.notify;
  gate = o.gate;
  refreshHealth = o.refreshHealth;
}

export const genSession = {
  get: () => state,
  version: () => version,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

export function useGenSession() {
  useSyncExternalStore(genSession.subscribe, genSession.version);
  return state;
}

export function privacyAcked(): boolean {
  return state?.tutorial ? tutAck : prefs.privacyAck();
}
export function ackPrivacy() {
  if (state?.tutorial) tutAck = true;
  else writePref('privacyAck', true);
  emit();
}

function avail() {
  return state?.tutorial ? { ok: true } : gate();
}

// ---------- 画布高亮 ----------
function syncHighlights() {
  const s = state;
  if (!s || s.origin.kind !== 'board') return;
  const hs: Highlight[] = [{ bbox: s.origin.snapshot.worldBBox, color: '#2b59c3', dashed: true, label: '出题选区' }];
  if (s.confirm && !s.confirm.manual && s.stage === 'confirming')
    for (const r of s.confirm.regions) {
      const reg = s.origin.snapshot.regions.find((x) => x.id === r.id);
      if (r.low && !r.choice && reg) hs.push({ bbox: reg.world, color: '#c99400', dashed: false, label: `${r.id} 待确认` });
    }
  store.setHighlights(hs);
}

// ---------- 会话生命周期 ----------
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\u0001') === [...b].sort().join('\u0001');

export function sessionFor(elementIds: readonly string[]): SessionState | null {
  return state && state.origin.kind === 'board' && sameIds(state.origin.elementIds, elementIds) ? state : null;
}

/** 会话里是否还有需要老师处理的内容（草稿或进行中的请求）。 */
export function sessionBusy(s = state): boolean {
  return !!s && (s.drafts.length > 0 || s.stage === 'recognizing' || s.stage === 'generating' || s.drafts.some((d) => d.busy));
}

function stopAll() {
  for (const t of timers.splice(0)) clearTimeout(t);
  abort?.abort();
  abort = null;
  if (jobId) void cancelJob(jobId);
  jobId = null;
}

/** 关闭会话：中止请求、丢弃草稿、清除画布高亮。调用方负责在有草稿时先征得老师同意。 */
export function closeSession() {
  if (!state) return;
  stopAll();
  state = null;
  sent = null;
  store.setHighlights([]);
  emit();
}

/** 为当前选区准备会话（不发送任何内容）。已有同一选区的会话则复用。 */
export function prepareBoardSession(elementIds: string[], tutorial?: TutorialScript): SessionState | null {
  const cur = sessionFor(elementIds);
  if (cur) return cur;
  if (sessionBusy()) return null;
  closeSession();
  const els = store.getElements(elementIds);
  if (!els.length) return null;
  const snapshot = buildSnapshot(els);
  const base = tutorial ? { ...DEFAULT_PARAMS, ...TUTORIAL_PARAMS } : prefs.params();
  state = {
    id: uid('s_'),
    origin: { kind: 'board', elementIds: [...elementIds], snapshot, bbox: elementsBBox(els) },
    tutorial,
    stage: 'previewing',
    failedAt: null,
    error: null,
    masks: [],
    recognition: null,
    confirm: null,
    params: { ...base, extra: undefined },
    extra: '',
    drafts: [],
    progress: '',
    slots: [],
    slotBatch: null,
    batches: {},
  };
  emit();
  return state;
}

export function setMasks(m: MaskRect[]) {
  if (!state) return;
  const hadRec = !!state.recognition;
  set({ masks: m });
  if (hadRec) notify('遮挡已修改：如需让 AI 重新阅读，请点「重新识别」');
}

export function setParams(p: GenParams) {
  if (!state) return;
  const { extra: _x, ...rest } = p;
  void _x;
  if (!state.tutorial && state.origin.kind === 'board') writePref('genParams', rest);
  set({ params: { ...rest } });
}
export function setExtra(v: string) {
  set({ extra: v });
}
export function setConfirm(d: ConfirmDraft) {
  set({ confirm: d });
}

// ---------- 识别 ----------
async function ensureSent() {
  const s = state!;
  if (s.origin.kind !== 'board') throw new Error('not a board session');
  const masksKey = JSON.stringify(s.masks);
  if (sent && sent.masksKey === masksKey) return sent;
  const image = canvasToDataUrl(composeSnapshot(s.origin.snapshot, s.masks));
  const hash = await hashString(image);
  sent = { image, hash, masksKey };
  db.putSnapshot(hash, image).catch(() => undefined);
  return sent;
}

function taskNameForFail(at: Stage): string {
  if (at === 'recognizing') return '板书识别';
  const o = state?.origin;
  if (o?.kind === 'branch') return '继续出题';
  if (o?.kind === 'compose') return o.req.kind === 'synthesis' ? '综合出题' : '按知识点出题';
  if (o?.kind === 'bank') return '从题库出题';
  return 'AI 出题';
}

function fail(e: unknown, at: Stage) {
  const f = e instanceof ApiFailure ? e : new ApiFailure('ERROR', e instanceof Error ? e.message : String(e));
  if (f.code === 'ABORTED') return;
  if (f.code === 'ACCESS_CODE_INVALID') setAccessCode('');
  if (f.code === 'MODEL_NOT_CONFIGURED' || f.code === 'NETWORK' || f.code.startsWith('ACCESS_CODE')) refreshHealth();
  set({ error: { code: f.code, message: f.message }, failedAt: at });
  showModelError({ task: taskNameForFail(at), error: f });
}

/** 识别结果里有需要老师确认的内容吗。 */
export function needsConfirm(rec: Recognition | null, d: ConfirmDraft | null): boolean {
  if (!rec || !d) return false;
  return d.regions.some((r) => r.low && !r.choice) || rec.pendingAssumptions.length > 0 || rec.personalInfoSuspected;
}

export async function recognizeNow(then: 'auto' | 'stop' = 'auto') {
  const s = state;
  if (!s || s.origin.kind !== 'board' || !avail().ok) return;
  set({ error: null, failedAt: null, stage: 'recognizing' });
  const origin = s.origin;
  if (s.tutorial) {
    const tut = s.tutorial;
    timers.push(
      window.setTimeout(() => {
        if (state?.id !== s.id) return;
        const rec = tut.recognize(origin.snapshot);
        const confirm = draftFromRecognition(rec);
        // 本地教程始终让老师先核对手写识别结果，不改变正式出题偏好。
        set({ recognition: rec, confirm, stage: 'confirming' });
      }, 700),
    );
    return;
  }
  const ac = new AbortController();
  abort = ac;
  const requestId = uid('rq');
  jobId = `rec_${requestId}`;
  try {
    const img = await ensureSent();
    const rec = await recognize(
      {
        requestId,
        image: img.image,
        snapshot: { width: origin.snapshot.width, height: origin.snapshot.height },
        regions: origin.snapshot.regions.map((r) => ({ id: r.id, bbox: r.px, elementCount: r.elementIds.length })),
        hints: { subject: s.params.subject, grade: s.params.grade },
      },
      ac.signal,
    );
    if (state?.id !== s.id) return;
    const d = draftFromRecognition(rec);
    // 学科以板书为准（老师选的）；识别出的学科不同时提醒一句，不擅自改
    const recSubject = subjectFromText(rec.subject);
    if (recSubject && recSubject !== store.board.subject && !state.tutorial) notify(`这段板书看起来像${SUBJECTS[recSubject].label}题，本板书的学科是${SUBJECTS[store.board.subject].label}：仍按${SUBJECTS[store.board.subject].label}出题（可在菜单里改板书学科，或在出题参数里改学科）`);
    const params = paramsForSubject({ ...state.params, grade: rec.grade || state.params.grade }, subjectOf(state.params.subject));
    if (!state.tutorial) writePref('genParams', params);
    if (!state.tutorial && rec.topics?.length) {
      void autoIngestKnowledge({
        points: rec.topics,
        subject: store.board.subject,
        grade: rec.grade || state.params.grade,
        boardId: store.board.id,
        source: 'ai_recognize',
      });
    }
    const stop = then === 'stop' || prefs.reviewRecognition() || needsConfirm(rec, d);
    set({ recognition: rec, confirm: d, params, stage: stop ? 'confirming' : 'configuring' });
    if (!stop) void generateNow();
  } catch (e) {
    if (state?.id !== s.id) return;
    if (ac.signal.aborted) {
      set({ stage: 'previewing' });
      return;
    }
    fail(e, 'recognizing');
    set({ stage: 'failed' });
  } finally {
    jobId = null;
  }
}

/** 跳过识别：老师手动描述板书（在检查器的「出题详情」里填写）。 */
export function manualEntry() {
  if (!state) return;
  set({
    recognition: null,
    confirm: { regions: [{ id: 'r0', kind: 'text', content: '', low: false, reason: '', question: '', candidates: [] }], adopted: new Set(), teacherNote: '', manual: true },
    error: null,
    failedAt: null,
    stage: 'confirming',
  });
}

// ---------- 画布上的核对 ----------
export function chooseCandidate(regionId: string, c: string | undefined) {
  const s = state;
  if (!s?.confirm) return;
  set({ confirm: { ...s.confirm, regions: s.confirm.regions.map((r) => (r.id === regionId ? { ...r, choice: r.choice === c ? undefined : c } : r)) } });
}
export function editRegion(regionId: string, content: string) {
  const s = state;
  if (!s?.confirm) return;
  // 老师亲手改过的内容视为已确认
  set({ confirm: { ...s.confirm, regions: s.confirm.regions.map((r) => (r.id === regionId ? { ...r, content: content.slice(0, 2000), low: false, choice: undefined } : r)) } });
}
export function setAdopted(id: string, on: boolean) {
  const s = state;
  if (!s?.confirm) return;
  const a = new Set(s.confirm.adopted);
  if (on) a.add(id);
  else a.delete(id);
  set({ confirm: { ...s.confirm, adopted: a } });
}

/** 核对完成（或「全部按默认继续」：未处理的保持识别原文、待确认属性不采用）→ 直接生成。 */
export function continueAfterConfirm() {
  const s = state;
  if (!s?.confirm) return;
  if (s.confirm.manual && !s.confirm.regions[0]?.content.trim()) {
    notify('请先填写板书描述', 'error');
    return;
  }
  set({ stage: 'configuring' });
  void generateNow();
}

/**
 * 原题有 AI 配图时，把它的绘图描述写成一段文字作为「图形」区域一起发给出题模型（不发图片）。
 * 配图元素本身若被圈进选区，也会作为快照的一部分被看到；这段文字保证点名、坐标与记号被准确读到。
 */
export function withSourceFigure(c: ConfirmedUnderstanding, elementIds: readonly string[]): ConfirmedUnderstanding {
  const fig = findSourceFigure(store.board.elements, elementIds);
  if (!fig || c.regions.some((r) => r.id === 'fig')) return c;
  const content = fig.figure.spec
    ? describeSpec(fig.figure.spec, fig.figure.summary, 1900)
    : (fig.figure.summary || '原题已配插图').slice(0, 1900);
  return { ...c, regions: [...c.regions, { id: 'fig', kind: 'figure' as const, content }].slice(0, 40) };
}

/** 当前会话已确认的识别结果（原题配图用）。 */
export function sessionConfirmed(): ConfirmedUnderstanding | null {
  const s = state;
  if (!s?.confirm || s.origin.kind !== 'board') return null;
  return buildConfirmed(s.confirm, s.recognition);
}

function buildConfirmed(d: ConfirmDraft, rec: Recognition | null): ConfirmedUnderstanding {
  const pending = rec?.pendingAssumptions ?? [];
  return {
    regions: d.regions
      .filter((r) => r.content.trim())
      .map((r) => ({
        id: r.id,
        kind: r.kind,
        content: (r.choice && r.question ? `${r.content}\n[老师确认] ${r.question} → ${r.choice}` : r.content).slice(0, 2000),
      })),
    adoptedAssumptions: pending.filter((p) => d.adopted.has(p.id)).map((p) => p.statement),
    rejectedAssumptions: pending.filter((p) => !d.adopted.has(p.id)).map((p) => p.statement),
    topics: rec?.topics ?? [],
    teacherNote: d.teacherNote,
    manual: d.manual,
  };
}

// ---------- 生成 ----------
function anchorOf(s: SessionState): BBox | null {
  if (s.origin.kind === 'board') return s.origin.bbox;
  if (s.origin.kind === 'compose' || s.origin.kind === 'bank') return s.origin.anchor;
  const p = store.getCard(s.origin.cardId);
  if (!p) return null;
  const b = cardBox(p);
  return { minX: b.x, minY: b.y, maxX: b.x + b.w, maxY: b.y + b.h };
}

export const draftHeight = (d: { key: string; question: Question }) => measuredHeight(`draft:${d.key}`) ?? estimateDraftHeight(d.question);
const draftBox = (d: SessionDraft): Box => ({ x: d.x, y: d.y, w: DRAFT_W, h: draftHeight(d) });
const DRAFT_W = 380;

/** 生成开始时预留落点：与题卡、笔迹、本会话已有草稿都不重叠。 */
function reserveSlots(s: SessionState, n: number): SessionSlot[] {
  const a = anchorOf(s);
  if (!a) return [];
  return placeNew(a, Array.from({ length: n }, () => SLOT_H), s.drafts.map(draftBox), { sourceIds: s.origin.kind === 'board' ? s.origin.elementIds : [] }).map((b) => ({
    ...b,
    id: uid('sl_'),
  }));
}

function landDraft(q: Question, batchId: string): string | null {
  const s = state;
  if (!s) return null;
  let slots = s.slots;
  if (!slots.length) slots = reserveSlots(s, 1);
  const slot = slots[0] ?? { x: 0, y: 0 };
  const liveId = slot.id ? slotLiveKey(s.id, slot.id) : null;
  const delta = liveId ? live.cards.get(liveId) : undefined;
  if (liveId && delta) live.setCard(liveId, null);
  const x = slot.x + (delta?.dx ?? 0);
  const y = slot.y + (delta?.dy ?? 0);
  const moved = Boolean(slot.moved || (delta && (Math.abs(delta.dx) > 0.5 || Math.abs(delta.dy) > 0.5)));
  const key = uid('d');
  state = {
    ...s,
    slots: slots.slice(1),
    drafts: [...s.drafts, { key, question: q, reviewed: false, busy: false, x, y, ...(moved ? { moved: true } : {}), batchId }],
  };
  emit();
  return key;
}

/**
 * 草稿实测高度出来后重新堆叠：每一批一列，自上而下按真实高度排（不重叠）；本批还没出来的占位接在后面。
 * 手动拖动过的草稿 / 占位卡保持原位，不被自动重排拉回；位置不变时不触发更新。
 */
export function relayoutDrafts() {
  const s = state;
  if (!s || !s.drafts.length) return;
  const byBatch = new Map<string, SessionDraft[]>();
  for (const d of s.drafts) {
    if (d.moved) continue;
    byBatch.set(d.batchId, [...(byBatch.get(d.batchId) ?? []), d]);
  }
  let changed = false;
  const pos = new Map<string, Box>();
  let slots = s.slots;
  for (const [batchId, ds] of byBatch) {
    const ordered = [...ds].sort((a, b) => a.y - b.y);
    const heights = ordered.map(draftHeight);
    const pendingIdx = batchId === s.slotBatch ? s.slots.map((sl, i) => (sl.moved ? -1 : i)).filter((i) => i >= 0) : [];
    const col = stack(ordered[0].x, ordered[0].y, [...heights, ...pendingIdx.map(() => SLOT_H)]);
    ordered.forEach((d, i) => pos.set(d.key, col[i]));
    if (pendingIdx.length) {
      const nextSlots = [...slots];
      let slotChanged = false;
      pendingIdx.forEach((si, k) => {
        const b = col[ordered.length + k];
        if (Math.abs(b.y - (nextSlots[si]?.y ?? -1)) > 0.5 || Math.abs(b.x - (nextSlots[si]?.x ?? -1)) > 0.5) {
          nextSlots[si] = { ...b, ...(nextSlots[si]?.id ? { id: nextSlots[si].id } : {}) };
          slotChanged = true;
        }
      });
      if (slotChanged) {
        slots = nextSlots;
        changed = true;
      }
    }
  }
  const drafts = s.drafts.map((d) => {
    const b = pos.get(d.key);
    if (!b || (Math.abs(b.x - d.x) < 0.5 && Math.abs(b.y - d.y) < 0.5)) return d;
    changed = true;
    return { ...d, x: b.x, y: b.y };
  });
  if (changed) {
    state = { ...s, drafts, slots };
    emit();
  }
}

async function requestFor(s: SessionState, meta: BatchMeta, count: number, avoid: string[]): Promise<GenerateInput> {
  const params = { ...meta.params, count };
  if (params.typeMix) {
    const mixSum = Object.values(params.typeMix).reduce((a, b) => a + (b ?? 0), 0);
    if (mixSum !== count) delete params.typeMix;
  }
  if (s.origin.kind === 'board') {
    const img = await ensureSent();
    return {
      idempotencyKey: uid('ik'),
      recognitionId: s.recognition?.recognitionId,
      image: img.image,
      confirmed: withSourceFigure(buildConfirmed(s.confirm!, s.recognition), s.origin.elementIds),
      params,
      avoidStems: avoid.slice(-10).map((x) => x.slice(0, 1000)),
    };
  }
  if (s.origin.kind === 'compose') {
    return {
      idempotencyKey: uid('ik'),
      compose: s.origin.req,
      ...(s.origin.bankRefs ? { bankRefs: s.origin.bankRefs } : {}),
      params,
      avoidStems: avoid.slice(-10).map((x) => x.slice(0, 1000)),
    };
  }
  if (s.origin.kind === 'bank') {
    return {
      idempotencyKey: uid('ik'),
      bank: { ids: s.origin.ids, mode: s.origin.mode },
      params,
      avoidStems: avoid.slice(-10).map((x) => x.slice(0, 1000)),
    };
  }
  const from = meta.from!;
  const image = from.figureSent && from.figure ? await assetDataUrl(from.figure.assetId) : null;
  if (from.figureSent && !image) throw new ApiFailure('FIGURE_UNREADABLE', '本题题图未能从本机读取，请取消勾选「附带题图」后重试。');
  return {
    idempotencyKey: uid('ik'),
    image: image ?? undefined,
    branch: branchRequestOf(from, depthOf(buildIndex(store.board.cards), s.origin.cardId)),
    params,
    avoidStems: avoidStemsFor(s.origin.cardId, store.board.cards, avoid),
  };
}

function landFor(s: SessionState) {
  return (q: Question) => (s.origin.kind === 'branch' ? childQuestion(landQuestion(q)) : landQuestion(q));
}

/** 生成一批（默认按参数里的数量）。 */
export async function generateNow(count?: number) {
  const s = state;
  if (!s || !avail().ok) return;
  if (s.origin.kind === 'board' && !s.confirm) return;
  const n = Math.max(1, Math.min(5, count ?? s.params.count));
  const ex = checkExtra(s.extra, s.params);
  if (ex.errors.length) {
    notify(ex.errors[0], 'error');
    return;
  }
  let meta: BatchMeta;
  if (s.origin.kind === 'board' || s.origin.kind === 'compose' || s.origin.kind === 'bank') meta = { params: { ...s.params, extra: normalizeExtra(s.extra) } };
  else {
    const parent = store.getCard(s.origin.cardId);
    if (!parent) {
      notify('源题卡已被删除，无法继续出题。', 'error');
      return;
    }
    const from = snapshotSource(parent, store.board.cards, s.origin.figCond, s.origin.sendFigure && !!parent.question.figure?.image);
    meta = { params: branchParams({ ...s.params, extra: s.extra }, n), from };
  }
  const batchId = uid('g_');
  // 先画连线与占位：结果出来后在原位替换
  set({ error: null, failedAt: null, stage: 'generating', progress: '正在提交…', slots: reserveSlots(s, n), slotBatch: batchId, batches: { ...s.batches, [batchId]: meta } });

  if (s.tutorial) {
    const qs = s.tutorial.questions(s.origin.kind === 'board' ? s.origin.snapshot : (null as never), s.params);
    if (typeof qs === 'string') {
      notify(qs, 'error');
      set({ stage: s.drafts.length ? 'reviewing' : 'configuring', progress: '', slots: [], slotBatch: null });
      return;
    }
    if (qs.length !== n) set({ slots: reserveSlots(state!, qs.length) });
    qs.forEach((q, i) =>
      timers.push(
        window.setTimeout(() => {
          if (state?.id !== s.id) return;
          set({ progress: `演示：载入第 ${i + 1}/${qs.length} 道预置题（不发送网络请求）…` });
          landDraft(landQuestion(q), batchId);
          if (i === qs.length - 1) set({ progress: '', stage: 'reviewing', slots: [], slotBatch: null });
        }, 600 * (i + 1)),
      ),
    );
    return;
  }

  const ac = new AbortController();
  abort = ac;
  let got = 0;
  const land = landFor(s);
  try {
    const input = await requestFor(state!, meta, n, s.drafts.map((d) => d.question.stem));
    await generateStream(input, ac.signal, (ev) => {
      if (state?.id !== s.id) return;
      if (ev.event === 'job') jobId = ev.data.jobId;
      else if (ev.event === 'progress') set({ progress: ev.data.message });
      else if (ev.event === 'warning') notify(ev.data.message, 'error');
      else if (ev.event === 'question') {
        got++;
        const landed = land(ev.data.question);
        if (!s.tutorial && landed.knowledgePoints.length) {
          void autoIngestKnowledge({
            points: landed.knowledgePoints,
            subject: subjectOf(meta.params.subject),
            grade: meta.params.grade,
            boardId: store.board.id,
            source: 'ai_generate',
          });
        }
        const dKey = landDraft(landed, batchId);
        if (dKey && ev.data.autoFigure) {
          void materializeAutoFigure(landed, ev.data.autoFigure).then((withFig) => {
            if (withFig !== landed) {
              setDrafts((ds) => ds.map((d) => (d.key === dKey ? { ...d, question: withFig } : d)));
              relayoutDrafts();
            }
          });
        }
      }
      else if (ev.event === 'done' && (ev.data.repaired || ev.data.figured)) {
        const notes: string[] = [];
        if (ev.data.repaired) notes.push(`自动审校修题 ${ev.data.repaired} 次`);
        if (ev.data.figured) notes.push(`自动配图 ${ev.data.figured} 道`);
        notify(`已完成出题（${notes.join(' · ')}）`);
      }
    });
    if (state?.id !== s.id) return;
    set({ stage: 'reviewing' });
  } catch (e) {
    if (state?.id !== s.id) return;
    const has = got + s.drafts.length > 0;
    if (ac.signal.aborted) {
      set({ stage: has ? 'reviewing' : 'cancelled' });
      notify('已取消出题' + (got ? `，保留已生成的 ${got} 题` : ''));
    } else {
      fail(e, 'generating');
      set({ stage: has ? 'reviewing' : 'failed' });
    }
  } finally {
    jobId = null;
    if (state?.id === s.id) set({ progress: '', slots: [], slotBatch: null });
    if (state?.id === s.id && (state.origin.kind === 'compose' || state.origin.kind === 'bank') && !state.drafts.length && state.stage !== 'generating') closeSession();
  }
}

/** 浮条主按钮：按当前阶段做「下一件事」。 */
export function runPrimary() {
  const s = state;
  if (!s) return;
  if (s.stage === 'previewing' || s.stage === 'cancelled' || (s.stage === 'failed' && s.failedAt === 'recognizing')) {
    if (s.confirm && s.stage !== 'previewing') return continueAfterConfirm();
    return void recognizeNow();
  }
  if (s.stage === 'confirming') return continueAfterConfirm();
  if (s.stage === 'configuring' || s.stage === 'reviewing' || s.stage === 'failed') return void generateNow();
}

export function cancelSession() {
  const s = state;
  if (!s) return;
  if (s.tutorial) {
    for (const t of timers.splice(0)) clearTimeout(t);
    set({ progress: '', slots: [], slotBatch: null, stage: s.stage === 'recognizing' ? 'previewing' : s.drafts.length ? 'reviewing' : 'configuring' });
    return;
  }
  if (jobId) void cancelJob(jobId);
  abort?.abort();
}

// ---------- 子题（继续出题） ----------
/** 基于某道题继续出题：建立分支会话并立即生成（草稿挂在父题右侧）。 */
export function startBranch(cardId: string, o: { params: GenParams; extra: string; figCond: string; sendFigure: boolean }): boolean {
  if (sessionBusy()) {
    notify('还有未处理的草稿或进行中的出题：先保留或丢弃它们', 'error');
    return false;
  }
  closeSession();
  const { extra: _x, ...params } = o.params;
  void _x;
  state = {
    id: uid('s_'),
    origin: { kind: 'branch', cardId, figCond: o.figCond, sendFigure: o.sendFigure },
    stage: 'configuring',
    failedAt: null,
    error: null,
    masks: [],
    recognition: null,
    confirm: null,
    params,
    extra: o.extra,
    drafts: [],
    progress: '',
    slots: [],
    slotBatch: null,
    batches: {},
  };
  emit();
  void generateNow(params.count);
  return true;
}

// ---------- 草稿 ----------
/**
 * 按知识点出题 / 综合题：建立会话并立即生成。
 * - 综合题：落点在来源题（题卡、原题笔迹）的右侧；生成的题挂在第一道来源题下（其余来源记为 alsoFrom，多条入线）；
 * - 按知识点出题：在视口里找一处空白放「知识点」框，题落在它右侧。
 */
export function startCompose(o: { req: ComposeRequest; cardIds: string[]; sourceKeys: string[]; labels: string[]; params: GenParams; extra: string; view: BBox; bankRefs?: { ids?: string[]; autoMatch?: boolean } }): boolean {
  if (sessionBusy()) {
    notify('还有未处理的草稿或进行中的出题：先保留或丢弃它们', 'error');
    return false;
  }
  closeSession();
  const boxes: Box[] = [];
  for (const id of o.cardIds) {
    const c = store.getCard(id);
    if (c) boxes.push(cardBox(c));
  }
  for (const key of o.sourceKeys) {
    const els = store.getElements(key.split('|'));
    if (els.length) {
      const b = elementsBBox(els);
      boxes.push({ x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY });
    }
  }
  let anchor: BBox;
  let frame: Box | undefined;
  if (boxes.length) {
    const u = unionBox(boxes)!;
    anchor = { minX: u.x, minY: u.y, maxX: u.x + u.w, maxY: u.y + u.h };
  } else {
    // 「知识点」框：视口左侧三分之一处开始找空白
    const fw = knowledgeFrame({ x: 0, y: 0 }, o.req.points).w;
    const fh = knowledgeFrame({ x: 0, y: 0 }, o.req.points).h;
    const start = { x: o.view.minX + (o.view.maxX - o.view.minX) * 0.12, y: o.view.minY + (o.view.maxY - o.view.minY) * 0.22, w: 1, h: 1 };
    const spot = placeColumn({ ...start, x: start.x - ANCHOR_GAP - 1 }, [fh], [...cardBoxes(), ...inkBoxes()], { w: fw })[0];
    frame = { x: spot.x, y: spot.y, w: fw, h: fh };
    anchor = { minX: frame.x, minY: frame.y, maxX: frame.x + frame.w, maxY: frame.y + frame.h };
  }
  const { extra: _x, ...params } = o.params;
  void _x;
  state = {
    id: uid('s_'),
    origin: { kind: 'compose', req: o.req, cardIds: o.cardIds, sourceKeys: o.sourceKeys, labels: o.labels, anchor, ...(frame ? { frame } : {}), ...(o.bankRefs ? { bankRefs: o.bankRefs } : {}) },
    stage: 'configuring',
    failedAt: null,
    error: null,
    masks: [],
    recognition: null,
    confirm: null,
    params,
    extra: o.extra,
    drafts: [],
    progress: '',
    slots: [],
    slotBatch: null,
    batches: {},
  };
  emit();
  void generateNow(params.count);
  return true;
}

/** 从题库出题：在当前视口空白处建立会话并流式生成草稿题卡。 */
export function startBankGen(o: { ids: string[]; mode: 'variant' | 'synthesis' | 'style'; labels: string[]; params: GenParams; extra: string; view: BBox }): boolean {
  if (sessionBusy()) {
    notify('还有未处理的草稿或进行中的出题：先保留或丢弃它们', 'error');
    return false;
  }
  closeSession();
  const fw = 180;
  const fh = 64;
  const start = { x: o.view.minX + (o.view.maxX - o.view.minX) * 0.12, y: o.view.minY + (o.view.maxY - o.view.minY) * 0.22, w: 1, h: 1 };
  const spot = placeColumn({ ...start, x: start.x - ANCHOR_GAP - 1 }, [fh], [...cardBoxes(), ...inkBoxes()], { w: fw })[0];
  const frame: Box = { x: spot.x, y: spot.y, w: fw, h: fh };
  const anchor: BBox = { minX: frame.x, minY: frame.y, maxX: frame.x + frame.w, maxY: frame.y + frame.h };
  const { extra: _x, ...params } = o.params;
  void _x;
  state = {
    id: uid('s_'),
    origin: { kind: 'bank', ids: o.ids, mode: o.mode, labels: o.labels, anchor, frame },
    stage: 'configuring',
    failedAt: null,
    error: null,
    masks: [],
    recognition: null,
    confirm: null,
    params,
    extra: o.extra,
    drafts: [],
    progress: '',
    slots: [],
    slotBatch: null,
    batches: {},
  };
  emit();
  void generateNow(params.count);
  return true;
}

export function setDraftReviewed(key: string, v: boolean) {
  setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, reviewed: v } : d)));
}

/** 生成中或草稿阶段拖动「知识点 / 题库」来源框：实时更新会话锚点，保留为题卡时沿用新位置。 */
export function moveSessionFrame(dx: number, dy: number) {
  if (!state) return;
  const o = state.origin;
  if ((o.kind !== 'compose' && o.kind !== 'bank') || !o.frame) return;
  const frame: Box = { ...o.frame, x: o.frame.x + dx, y: o.frame.y + dy };
  const anchor: BBox = { minX: frame.x, minY: frame.y, maxX: frame.x + frame.w, maxY: frame.y + frame.h };
  state = { ...state, origin: { ...o, frame, anchor } };
  emit();
}

/** 生成中拖动「生成中」占位卡：结果落地时会直接出现在拖动后的新位置。 */
export function moveSessionSlot(target: string | number, dx: number, dy: number) {
  if (!state) return;
  const idx = typeof target === 'number' ? target : state.slots.findIndex((sl) => sl.id === target);
  if (idx < 0 || idx >= state.slots.length) return;
  const slots = state.slots.map((sl, i) => (i === idx ? { ...sl, x: sl.x + dx, y: sl.y + dy, moved: true } : sl));
  state = { ...state, slots };
  emit();
}

/** 拖动草稿题卡：保留为正式题卡时直接沿用拖动后的新位置。 */
export function moveSessionDraft(key: string, dx: number, dy: number) {
  if (!state) return;
  const drafts = state.drafts.map((d) => (d.key === key ? { ...d, x: d.x + dx, y: d.y + dy, moved: true } : d));
  state = { ...state, drafts };
  emit();
}
export function editDraft(key: string, q: Question) {
  // 改了内容就要重新核对
  setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, question: q, reviewed: JSON.stringify(q) === JSON.stringify(d.question) ? d.reviewed : false } : d)));
}
export function markAllDraftsReviewed() {
  setDrafts((ds) => markAllReviewed(ds));
}

export function discardOne(key: string) {
  setDrafts((ds) => discardDraft(ds, key));
  afterDraftsChange();
}

export async function regenerateDraft(key: string) {
  const s = state;
  const target = s?.drafts.find((d) => d.key === key);
  if (!s || !target) return;
  if (s.tutorial) {
    notify('演示中不支持换一道；真实使用时会按已确认的识别结果重新出这一题。');
    return;
  }
  if (!avail().ok) return;
  const meta = s.batches[target.batchId];
  if (!meta) return;
  setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, busy: true, error: undefined } : d)));
  const land = landFor(s);
  const ac = new AbortController();
  try {
    let next: Question | null = null;
    let nextAutoFig: import('./api').FigureResponse | undefined;
    // 换一道：保持这一题原来的题型（多题型批次里每题题型不同）
    const one: BatchMeta = {
      ...meta,
      params: { ...meta.params, type: target.question.type, types: [target.question.type], typeMix: { [target.question.type]: 1 }, count: 1 },
    };
    const input = await requestFor(s, one, 1, [target.question.stem, ...s.drafts.filter((d) => d.key !== key).map((d) => d.question.stem)]);
    await generateStream(input, ac.signal, (ev) => {
      if (ev.event === 'question') {
        next = land(ev.data.question);
        nextAutoFig = ev.data.autoFigure;
      }
    });
    if (next && nextAutoFig) {
      next = await materializeAutoFigure(next, nextAutoFig);
    }
    if (next && (next as Question).knowledgePoints.length && !s.tutorial) {
      void autoIngestKnowledge({
        points: (next as Question).knowledgePoints,
        subject: subjectOf(meta.params.subject),
        grade: meta.params.grade,
        boardId: store.board.id,
        source: 'ai_generate',
      });
    }
    setDrafts((ds) => replaceDraft(ds, key, next));
  } catch (e) {
    const f = e instanceof ApiFailure ? e : new ApiFailure('ERROR', e instanceof Error ? e.message : String(e));
    setDrafts((ds) => replaceDraft(ds, key, null, f.code === 'ABORTED' ? '已取消' : f.message));
    if (f.code !== 'ABORTED') showModelError({ task: '换一道', error: f });
  }
}

function afterDraftsChange() {
  const s = state;
  if (!s) return;
  if (!s.drafts.length && s.stage === 'reviewing') {
    // 一批都处理完了：子题会话直接结束；板书会话保留（可以再出一批），但草稿列重新落位
    if (s.origin.kind !== 'board') closeSession();
    else set({ slots: [], slotBatch: null });
  }
}

/** 保留草稿（默认全部）→ 正式题卡，就落在草稿原来的位置。 */
export async function keepDrafts(keys?: string[]): Promise<number> {
  const s = state;
  if (!s) return 0;
  const plan = keepPlan(s.drafts, keys);
  if (!plan.cards.length) return 0;
  const byBatch = new Map<string, { question: Question; reviewed: boolean; x: number; y: number }[]>();
  for (const d of plan.keep) {
    const arr = byBatch.get(d.batchId) ?? [];
    arr.push({ question: d.question, reviewed: d.reviewed, x: d.x, y: d.y });
    byBatch.set(d.batchId, arr);
  }
  let made = 0;
  let missFig = 0;
  let unreviewed = 0;
  if (s.origin.kind === 'compose') {
    const o = s.origin;
    const parents = o.cardIds.filter((id) => store.getCard(id));
    for (const [batchId, items] of byBatch) {
      const meta = s.batches[batchId];
      const compose: ComposeMeta = {
        kind: o.req.kind,
        points: o.req.points,
        sources: o.labels.map((label, i) => ({ label, ...(o.cardIds[i] ? { cardId: o.cardIds[i] } : {}), ...(o.sourceKeys[i - o.cardIds.length] ? { sourceKey: o.sourceKeys[i - o.cardIds.length] } : {}) })),
        ...(o.frame ? { anchor: o.frame } : {}),
        ...(figureContextOf(o.req.sources) ? { figureContext: figureContextOf(o.req.sources) } : {}),
        request: o.req,
      };
      const cards = makeCardsAt(items, {
        ...(parents[0] ? { parentId: parents[0] } : {}),
        ...(parents.length > 1 ? { alsoFrom: parents.slice(1) } : {}),
        gen: { mode: 'compose', at: Date.now(), batchId, params: meta.params, compose },
      });
      store.addCards(cards);
      made += cards.length;
      unreviewed += cards.filter((c) => !c.reviewed).length;
      missFig += cards.filter((c) => figureState(c.question) === 'missing').length;
    }
  } else if (s.origin.kind === 'bank') {
    const o = s.origin;
    for (const [batchId, items] of byBatch) {
      const meta = s.batches[batchId];
      const cards = makeCardsAt(items, {
        gen: {
          mode: 'bank',
          at: Date.now(),
          batchId,
          params: meta.params,
          bank: { ids: o.ids, mode: o.mode, labels: o.labels, ...(o.frame ? { anchor: o.frame } : {}) },
        },
      });
      store.addCards(cards);
      made += cards.length;
      unreviewed += cards.filter((c) => !c.reviewed).length;
      missFig += cards.filter((c) => figureState(c.question) === 'missing').length;
    }
  } else if (s.origin.kind === 'board') {
    const img = s.tutorial ? { hash: 'tutorial-local' } : await ensureSent();
    for (const [batchId, items] of byBatch) {
      const meta = s.batches[batchId];
      const source: SourceRef = {
        elementIds: s.origin.elementIds,
        bbox: s.origin.bbox,
        snapshotHash: img.hash,
        recognitionId: s.recognition?.recognitionId,
        confirmed: withSourceFigure(buildConfirmed(s.confirm!, s.recognition), s.origin.elementIds),
        params: meta.params,
      };
      const cards = makeCardsAt(items, { source, tutorial: !!s.tutorial, gen: { mode: 'board', at: Date.now(), batchId, params: meta.params } });
      store.addCards(cards);
      made += cards.length;
      unreviewed += cards.filter((c) => !c.reviewed).length;
      missFig += cards.filter((c) => figureState(c.question) === 'missing').length;
    }
  } else {
    const parent = store.getCard(s.origin.cardId);
    if (!parent) {
      notify('源题卡已被删除，无法保留子题。', 'error');
      return 0;
    }
    const opened = revealCard(parent.id) + (parent.collapsed ? 1 : 0);
    if (parent.collapsed) setCollapsed([parent.id], false);
    for (const [batchId, items] of byBatch) {
      const meta = s.batches[batchId];
      // 子题审核状态：老师在草稿上勾过的保留，其余待审核；题图不继承
      const cards = makeCardsAt(items, { parentId: parent.id, gen: branchGen(meta.params, meta.from!, batchId) });
      store.addCards(cards);
      made += cards.length;
      unreviewed += cards.filter((c) => !c.reviewed).length;
      missFig += cards.filter((c) => figureState(c.question) === 'missing').length;
    }
    if (opened) notify('已展开收起的分支以显示新题');
  }
  if (!state || state.id !== s.id) return made;
  state = { ...state, drafts: state.drafts.filter((d) => !plan.keep.some((k) => k.key === d.key)) };
  emit();
  notify(
    `已保留 ${made} ${s.origin.kind === 'branch' ? '道子题' : s.origin.kind === 'compose' ? (s.origin.req.kind === 'synthesis' ? '道综合题' : '道题') : s.origin.kind === 'bank' ? '道题库新题' : '张题卡'}${unreviewed ? `，其中 ${unreviewed} 张待审核` : ''}${missFig ? `，${missFig} 张待补图` : ''}`,
  );
  if (!state.drafts.length && state.stage !== 'generating') {
    if (s.origin.kind === 'board') store.setSelection([]);
    closeSession();
  }
  return made;
}

/** 未配置模型时：放置内置演示题卡（与圈选内容无关，显著标注）。 */
export function placeDemo() {
  const s = state;
  if (!s || s.origin.kind !== 'board') return;
  const slots = placeNew(s.origin.bbox, DEMO_QUESTIONS.map((q) => estimateCardHeight(q)), [], { sourceIds: s.origin.elementIds });
  const cards = makeCardsAt(
    DEMO_QUESTIONS.map((q, i) => ({ question: q, reviewed: false, x: slots[i].x, y: slots[i].y })),
    { demo: true },
  );
  store.addCards(cards);
  notify('已放置演示题卡（演示数据，非识别结果）');
  store.setSelection([]);
  closeSession();
}

export function summary(s = state) {
  return batchSummary(s?.drafts ?? []);
}

export { estimateDraftHeight };
