import type { BBox } from '../board/types';
import type { ConfirmedUnderstanding, FigureRef, GenParams, Question, QuestionOption, QuestionType } from '../ai/types';

export interface CardVersion {
  question: Question;
  at: number;
  reason: '生成' | '重生成' | '编辑' | '回退' | '配图';
}

/** 题卡与来源板书的关联（只存本机）。 */
export interface SourceRef {
  elementIds: string[];
  bbox: BBox;
  /** 快照摘要值（SHA-256 前 16 位），快照本体存本机 IndexedDB 用于单题重生成 */
  snapshotHash: string;
  recognitionId?: string;
  confirmed: ConfirmedUnderstanding;
  params: GenParams;
}

/**
 * 「基于此题继续出题」时父题的源快照：生成当时冻结，父题之后被编辑，子题与它的重生成仍按这里的内容。
 * 只含题干、选项等题设，不含父题答案与解析。
 */
export interface BranchSource {
  cardId: string;
  /** 父题当时的版本号（versions.length） */
  cardVersion: number;
  question: { type: QuestionType; stem: string; options: QuestionOption[]; knowledgePoints: string[] };
  /** 老师确认的图形条件（文字），随请求发送 */
  figureConditions: string;
  /** 根题当时采纳/未采纳的假设（未采纳的不得作为题设） */
  adoptedAssumptions: string[];
  rejectedAssumptions: string[];
  /** 父题当时的题图引用（仅追溯与「复用父题图」用；不会自动挂给子题） */
  figure?: FigureRef;
  /** 是否随请求发送了父题题图（老师在预览后勾选） */
  figureSent?: boolean;
}

/** 题卡的生成信息（新题卡都有；旧题卡没有，按 source.params 理解）。 */
/** 按知识点出题 / 综合题的来源（生成当时冻结）。 */
export interface ComposeMeta {
  kind: 'knowledge' | 'synthesis';
  /** 考查的知识点 */
  points: string[];
  /** 综合题的来源：题卡（同一块板书）或原题（来源笔迹的键），只用于展示与追溯 */
  sources: { cardId?: string; sourceKey?: string; label: string }[];
  /** 「知识点」来源框在白板上的位置（世界坐标；按知识点出题时才有） */
  anchor?: { x: number; y: number; w: number; h: number };
  /** 发给模型的来源题配图描述（文字），AI 生图时也作为图形条件 */
  figureContext?: string;
  /** 生成当时的完整请求（单题「换一道」沿用） */
  request?: import('../ai/compose').ComposeRequest;
}

export interface BankGenMeta {
  ids: string[];
  mode: 'variant' | 'synthesis' | 'style';
  labels: string[];
  anchor?: { x: number; y: number; w: number; h: number };
}

export interface GenerationMeta {
  mode: 'board' | 'branch' | 'compose' | 'bank';
  at: number;
  /** 同一次生成请求的批次 id */
  batchId: string;
  /** 生成时的参数（含额外要求）；单题重生成沿用 */
  params: GenParams;
  from?: BranchSource;
  compose?: ComposeMeta;
  bank?: BankGenMeta;
}

export interface QuestionCard {
  id: string;
  /** 世界坐标 */
  x: number;
  y: number;
  w: number;
  question: Question;
  /** 老师已逐题勾选「我已核对答案」 */
  reviewed: boolean;
  /** 演示数据（非识别结果）——必须显著标识 */
  demo: boolean;
  /** 演示教程中放置的题卡（预置题，非 AI 生成）——必须显著标识，不能重生成 */
  tutorial?: boolean;
  versions: CardVersion[];
  source?: SourceRef;
  /** 扩展树：父题卡 id（同一块板书内）。没有 = 根题 */
  parentId?: string;
  /** 综合题的其他来源题（多父；树形只按 parentId，见 cards/tree.ts） */
  alsoFrom?: string[];
  /** 父题被删除、本题保留时记录原父题 id（只用于提示，不参与树关系） */
  detachedFrom?: string;
  /**
   * 在白板上收起本题的子孙（题卡与连线都不显示）。白板与题目树侧栏共用这一状态，随板书保存、备份。
   * 没有子题时不起作用；为 false 时不写该字段。
   */
  collapsed?: boolean;
  /**
   * 老师手动拖动过位置：自动让位（内容变高、新题落位）时不移动它；「整理布局」会清除这个标记。
   * 只认 true；旧数据没有该字段 = 可自动调整。
   */
  pinned?: boolean;
  gen?: GenerationMeta;
  createdAt: number;
  updatedAt: number;
}
