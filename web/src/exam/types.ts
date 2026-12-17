// 试卷数据模型（只存老师本机 IndexedDB 的 papers 库）。设计见 docs/EXAM-PAPER.md。
import type { Question } from '../ai/types';
import type { PaperLayoutSetting } from '../export/paperFormat';

/** 题目来源：加入试卷时记录，用于追溯与「从白板更新此题」。 */
export interface ExamItemSource {
  boardId: string;
  boardTitle: string;
  cardId: string;
  /** 加入/更新时题卡的版本号（versions.length） */
  cardVersion: number;
  /** 加入/更新时题卡题目内容的哈希，用于判断白板题卡是否已改动 */
  questionHash: string;
  /** 加入/更新时题卡的审核状态 */
  reviewed: boolean;
  takenAt: number;
}

export const FIGURE_POSITIONS = ['center', 'left', 'right', 'beside'] as const;
export type FigurePosition = (typeof FIGURE_POSITIONS)[number];

export interface ExamItem {
  id: string;
  /** 独立快照：白板题卡之后的修改不会影响这里 */
  question: Question;
  /** 本题在试卷中的审核状态；在试卷里改内容后立即撤销 */
  reviewed: boolean;
  demo: boolean;
  tutorial: boolean;
  /** 分值；null = 未设分 */
  score: number | null;
  /** 学生版答题空白（行数） */
  answerLines: number;
  /** 仅本卷生效，缺省为题干下方居中。 */
  figurePosition?: FigurePosition;
  /** 是否在试卷里改过内容（与白板题卡不再一致） */
  editedInPaper: boolean;
  /** 卷内修改次数 */
  revision: number;
  source: ExamItemSource;
  addedAt: number;
  updatedAt: number;
}

export interface ExamPaper {
  schema: 1;
  id: string;
  title: string;
  subtitle: string;
  /** 考试时长（分钟）；null = 不显示 */
  durationMin: number | null;
  instructions: string;
  /** 填写栏，如「班级 姓名 学号」 */
  fields: { enabled: boolean; text: string };
  /** 按题型分节（items 数组保持按题型稳定排序） */
  groupByType: boolean;
  /** 纸张规格与密封线（旧数据没有 → A4 竖版、无密封线） */
  layout: PaperLayoutSetting;
  /** 字号（基准 + 各项单独设置）；旧试卷没有 → 标准（与升级前相同） */
  typography?: import('./typography').PaperTypography;
  /** 教师版每题后印「知识点：…」（旧数据没有 → 印） */
  teacherKnowledge?: boolean;
  items: ExamItem[];
  createdAt: number;
  updatedAt: number;
}

export interface PaperSummary {
  id: string;
  title: string;
  updatedAt: number;
  itemCount: number;
}
