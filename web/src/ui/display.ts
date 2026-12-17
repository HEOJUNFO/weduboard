// 答案显示规则（纯逻辑，check:ux 验证）。
//
// 两种显示环境（原「备课 / 课堂」开关已取消，学生在场时的保护改为跟着「投屏」走）：
// - desk：平时（备课）。只有老师看屏幕；答案默认折叠（可在设置里改为默认展开），每张题卡可单独展开。
// - present：投屏。全班都看得见：答案一律不直接显示——已核对的题可「显示答案」向全班揭示；
//   任何题都可「按住查看」（松手即隐藏），供老师自己核对；控件放大，不显示检查器，隐藏组卷等备课入口。
// 底线：未核对的题，答案绝不会以「揭示」的方式出现；只有老师按住时才短暂可见。
import type { Tool } from '../board/types';

export type ViewEnv = 'desk' | 'present';

export function viewEnv(present: boolean): ViewEnv {
  return present ? 'present' : 'desk';
}

/** 题卡默认是否展开答案（备课时的全局设置；默认折叠）。 */
export const DEFAULT_SHOW_ANSWERS = false;

export type AnswerMode = 'shown' | 'folded' | 'hidden';

export interface AnswerState {
  env: ViewEnv;
  reviewed: boolean;
  demo: boolean;
  /** 投屏时已向全班揭示（只对已核对题有效） */
  revealed: boolean;
  /** 老师正按住查看 */
  peeking: boolean;
  /** 备课时这张卡的展开状态（未操作过 = 全局默认） */
  deskOpen: boolean;
}

/**
 * 答案区的显示方式：
 * - shown：显示答案与解析
 * - folded：显示一行「答案 ▸」，点开即可（备课）
 * - hidden：不显示答案区（投屏下未揭示）
 */
export function answerMode(s: AnswerState): AnswerMode {
  if (s.env === 'desk') return s.deskOpen ? 'shown' : 'folded';
  if (s.peeking) return 'shown';
  if (s.revealed && canRevealToClass(s)) return 'shown';
  return 'hidden';
}

/** 能否向全班揭示答案：已核对、且不是演示数据。 */
export function canRevealToClass(c: { reviewed: boolean; demo: boolean }): boolean {
  return c.reviewed && !c.demo;
}

/** 按住多久算「查看」（毫秒）。 */
export const PEEK_HOLD_MS = 600;

/** 投屏下可用的画布工具：画笔、橡皮、套索（圈选出题）、平移。 */
export const PRESENT_TOOLS: readonly Tool[] = ['pen', 'eraser', 'lasso', 'hand'];

export function toolsFor(env: ViewEnv): readonly Tool[] | null {
  return env === 'present' ? PRESENT_TOOLS : null;
}

/** 选区出题条是否显示：投屏时也显示（课堂上要能直接圈选出题），只有读取中不显示。 */
export function selectionBarVisible(o: { hasSelection: boolean; readOnly: boolean }): boolean {
  return o.hasSelection && !o.readOnly;
}

export type CardControl = 'review' | 'answerToggle' | 'reveal' | 'peek' | 'more' | 'branchKnob' | 'foldKnob';

/**
 * 题卡上出现的控件。
 * - 备课：核对、答案展开、⋯、继续出题、收起子题；
 * - 投屏：揭示（已核对题）、按住查看、核对（老师按住核对后可当场确认）、收起子题。
 */
export function cardControls(env: ViewEnv, card: { demo: boolean; tutorial?: boolean }): CardControl[] {
  const branch = !card.demo && !card.tutorial;
  if (env === 'present') return ['review', 'reveal', 'peek', 'foldKnob'];
  return ['review', 'answerToggle', 'more', 'foldKnob', ...(branch ? (['branchKnob'] as const) : [])];
}

/** 组卷入口：投屏下隐藏。 */
export const examEntryVisible = (env: ViewEnv) => env === 'desk';

/** 投屏时出题数量范围（浮条只给数量步进，不展开其他参数）。 */
export function clampPresentCount(n: number): number {
  return Math.max(1, Math.min(5, Math.round(n) || 1));
}

/** 已取消的「课堂模式」相关偏好：课堂模式开关、检查器左右站位（只在课堂模式下生效）。 */
export const LEGACY_PREFS = ['wb:classroom', 'wb:drawerSide'] as const;

/** 读到旧键就删掉（一次性迁移；学生在场时的保护已改由投屏承担）。返回删掉的键。 */
export function dropLegacyClassroomPref(ls: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined): string[] {
  if (!ls) return [];
  const out: string[] = [];
  try {
    for (const k of LEGACY_PREFS) {
      if (ls.getItem(k) == null) continue;
      ls.removeItem(k);
      out.push(k);
    }
  } catch {
    /* 隐私模式：不可用就算了 */
  }
  return out;
}
