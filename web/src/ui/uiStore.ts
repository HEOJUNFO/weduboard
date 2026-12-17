// 界面状态（不含板书内容）：检查器抽屉栈、投屏、答案默认显示。
// 小偏好存 localStorage（与 useLocal 同一前缀 wb:）。
import { useSyncExternalStore } from 'react';
import { DEFAULT_SHOW_ANSWERS, dropLegacyClassroomPref, viewEnv, type ViewEnv } from './display';

export type DrawerEntry =
  | { kind: 'session' }
  | { kind: 'draft'; key: string }
  | { kind: 'card'; id: string; tab?: InspectorTab }
  | { kind: 'item'; id: string }
  | { kind: 'tree'; focus: string | null }
  | { kind: 'branch'; cardId: string };

export type InspectorTab = 'content' | 'figure' | 'source' | 'versions' | 'branch';

/** AI 图工作台（原题配图 / 手绘转图）的打开请求 */
export type StudioReq =
  | { mode: 'source'; sourceIds: string[]; existingId?: string; confirmed?: import('../ai/types').ConfirmedUnderstanding; subject?: string; grade?: string; type?: import('../ai/types').QuestionType }
  | { mode: 'sketch'; sketchIds: string[]; existingId?: string; attachCardId?: string };

/** 「按知识点出题 / 综合题」对话框的打开请求（预填） */
export interface ComposeOpen {
  points?: string[];
  cardIds?: string[];
  /** 原题来源（sourceKeyOf 的键） */
  sourceKeys?: string[];
  synthesis?: boolean;
}

/** 从主面板跳转到题库抽屉时的附带意图（直达文件夹导入详情或筛选某导入批次） */
export type BankIntent =
  | { kind: 'import'; jobId: string }
  | { kind: 'batch'; batchId: string; label: string };

export type SettingsTarget = 'setup' | 'manual' | 'models' | 'usage' | 'contexts' | 'about';

interface UiState {
  studio: StudioReq | null;
  /** 白板上多选的题卡（Ctrl/⌘/Shift + 点击），用于综合题、批量加入试卷 */
  cardSel: string[];
  compose: ComposeOpen | null;
  /** 打开组卷工作台时预设的知识点筛选（题卡知识点标签 →「在组卷工作台按此知识点筛选」） */
  examKp: string | null;
  present: boolean;
  showAnswers: boolean;
  drawer: DrawerEntry[];
  examOpen: boolean;
  bankOpen: boolean;
  knowledgeOpen: boolean;
  knowledgeGraphOpen: boolean;
  knowledgeGraphSubject: string | null;
  bankIntent: BankIntent | null;
  /** 「继续出题」预设浮条所在的题卡 */
  branchPop: string | null;
  /** 题卡「⋯」菜单所在的题卡 */
  cardMenu: string | null;
  /** 组卷工作台里被选中的试卷题目（纸面 ↔ 大纲 ↔ 检查器同步） */
  focusItem: string | null;
  /** 模型配置与教学护栏弹窗 */
  settingsTab: SettingsTarget | null;
  /** ⌘K 备课教研编排面板 */
  commandOpen: boolean;
}

function read<T>(k: string, d: T): T {
  try {
    const raw = localStorage.getItem(`wb:${k}`);
    return raw == null ? d : (JSON.parse(raw) as T);
  } catch {
    return d;
  }
}
function write(k: string, v: unknown) {
  try {
    localStorage.setItem(`wb:${k}`, JSON.stringify(v));
  } catch {
    /* 隐私模式 */
  }
}

// 旧版「课堂模式」偏好已取消：启动时删掉旧键（保护改由投屏承担）
if (typeof localStorage !== 'undefined') dropLegacyClassroomPref(localStorage);

let state: UiState = {
  studio: null,
  cardSel: [],
  compose: null,
  examKp: null,
  present: false,
  showAnswers: typeof localStorage !== 'undefined' ? read('showAnswers', DEFAULT_SHOW_ANSWERS) : DEFAULT_SHOW_ANSWERS,
  drawer: [],
  examOpen: false,
  bankOpen: false,
  knowledgeOpen: false,
  knowledgeGraphOpen: false,
  knowledgeGraphSubject: null,
  bankIntent: null,
  branchPop: null,
  cardMenu: null,
  focusItem: null,
  settingsTab: null,
  commandOpen: false,
};
const listeners = new Set<() => void>();
function set(patch: Partial<UiState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export const ui = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
  setPresent(v: boolean) {
    set({ present: v, branchPop: null, cardMenu: null, ...(v ? { bankOpen: false, knowledgeOpen: false, knowledgeGraphOpen: false, settingsTab: null, commandOpen: false } : {}) });
  },
  setShowAnswers(v: boolean) {
    write('showAnswers', v);
    set({ showAnswers: v });
  },
  /** 打开检查器：push = 在当前之上（可返回）；否则替换整个栈 */
  open(e: DrawerEntry, push = false) {
    const top = state.drawer[state.drawer.length - 1];
    if (top && JSON.stringify(top) === JSON.stringify(e)) return;
    set({ drawer: push ? [...state.drawer, e] : [e], branchPop: null, cardMenu: null });
  },
  /** 替换栈顶（上一题/下一题、切页签），不增加返回层级 */
  replaceTop(e: DrawerEntry) {
    set({ drawer: state.drawer.length ? [...state.drawer.slice(0, -1), e] : [e] });
  },
  back() {
    set({ drawer: state.drawer.slice(0, -1) });
  },
  closeDrawer() {
    if (state.drawer.length) set({ drawer: [] });
  },
  /** 关闭栈中所有满足条件的层（例如题卡被删除） */
  dropWhere(pred: (e: DrawerEntry) => boolean) {
    const next = state.drawer.filter((e) => !pred(e));
    if (next.length !== state.drawer.length) set({ drawer: next });
  },
  setExamOpen(v: boolean) {
    set({ examOpen: v, ...(v ? { bankOpen: false, knowledgeOpen: false } : {}), branchPop: null, drawer: v ? state.drawer.filter((e) => e.kind === 'item') : state.drawer.filter((e) => e.kind !== 'item') });
  },
  setBankOpen(v: boolean) {
    set({ bankOpen: v, ...(v ? { knowledgeOpen: false } : { bankIntent: null }), branchPop: null, cardMenu: null });
  },
  setKnowledgeOpen(v: boolean) {
    set({ knowledgeOpen: v, ...(v ? { bankOpen: false } : {}), branchPop: null, cardMenu: null });
  },
  openKnowledgeGraph(subject?: string | null) {
    set({ knowledgeGraphOpen: true, knowledgeGraphSubject: subject ?? null, branchPop: null, cardMenu: null });
  },
  closeKnowledgeGraph() {
    if (state.knowledgeGraphOpen) set({ knowledgeGraphOpen: false });
  },
  openBankImport(jobId: string) {
    set({ bankOpen: true, knowledgeOpen: false, bankIntent: { kind: 'import', jobId }, branchPop: null, cardMenu: null });
  },
  openBankBatch(batchId: string, label: string) {
    set({ bankOpen: true, knowledgeOpen: false, bankIntent: { kind: 'batch', batchId, label }, branchPop: null, cardMenu: null });
  },
  consumeBankIntent() {
    if (state.bankIntent) set({ bankIntent: null });
  },
  setBranchPop(id: string | null) {
    set({ branchPop: id, cardMenu: null });
  },
  setCardMenu(id: string | null) {
    set({ cardMenu: id, branchPop: null });
  },
  openStudio(req: StudioReq) {
    set({ studio: req, cardMenu: null, branchPop: null });
  },
  closeStudio() {
    if (state.studio) set({ studio: null });
  },
  toggleCardSel(id: string) {
    set({ cardSel: state.cardSel.includes(id) ? state.cardSel.filter((x) => x !== id) : [...state.cardSel, id], cardMenu: null, branchPop: null });
  },
  setCardSel(ids: string[]) {
    if (ids.length || state.cardSel.length) set({ cardSel: [...new Set(ids)] });
  },
  openCompose(req: ComposeOpen) {
    set({ compose: req, cardMenu: null, branchPop: null });
  },
  setExamKp(kp: string | null) {
    if (kp !== state.examKp) set({ examKp: kp });
  },
  closeCompose() {
    if (state.compose) set({ compose: null });
  },
  setFocusItem(id: string | null) {
    if (id !== state.focusItem) set({ focusItem: id });
  },
  openSettings(tab: SettingsTarget = 'models') {
    set({ settingsTab: tab, cardMenu: null, branchPop: null });
  },
  closeSettings() {
    if (state.settingsTab) set({ settingsTab: null });
  },
  setCommandOpen(v: boolean) {
    set({ commandOpen: v, cardMenu: null, branchPop: null });
  },
};

export function useUi(): UiState {
  return useSyncExternalStore(ui.subscribe, ui.get);
}

export function envOf(s: UiState = state): ViewEnv {
  return viewEnv(s.present);
}

export function useEnv(): ViewEnv {
  const s = useUi();
  return viewEnv(s.present);
}
