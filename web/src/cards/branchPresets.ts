// 「继续出题」意图组合器（纯逻辑）：
// - 难度调整（降低一档 / 保持同档 / 提高一档）为单选互斥轴；
// - 变式方向支持多选叠加，并显式声明互斥关系（如「同类换数」与结构改写类互斥、「降低一档」与综合/含参/分类讨论互斥）；
// - 所有单选与兼容组合生成的额外要求文本必须通过 checkExtra（无题型/题数/难度冲突词、无个人信息、总长 ≤ EXTRA_MAX），由 check:ux 验证。
import { DIFFICULTIES, EXTRA_MAX, type Difficulty, type GenParams } from '../ai/types';

export type BranchDifficultyShift = -1 | 0 | 1;

export interface BranchShiftOption {
  shift: BranchDifficultyShift;
  id: 'easier' | 'same' | 'harder';
  label: string;
  shortLabel: string;
  hint: string;
  extra: string;
}

export const BRANCH_SHIFTS: readonly BranchShiftOption[] = [
  {
    shift: -1,
    id: 'easier',
    label: '降低一档',
    shortLabel: '降一档',
    hint: '减少推理步骤，突出基本概念与基本方法',
    extra: '减少推理步骤，突出基本概念与基本方法。',
  },
  {
    shift: 0,
    id: 'same',
    label: '保持同档',
    shortLabel: '同难度',
    hint: '保持与原题相近的考查层次',
    extra: '',
  },
  {
    shift: 1,
    id: 'harder',
    label: '提高一档',
    shortLabel: '提一档',
    hint: '增加推理深度，提升综合分析要求',
    extra: '在原题基础上增加推理深度，提升综合分析要求。',
  },
];

export type BranchModifierId =
  | 'rephrase'
  | 'context'
  | 'reverse'
  | 'trap'
  | 'cross_kp'
  | 'parameter'
  | 'case_split'
  | 'scaffold'
  | 'visual'
  | 'open_end';

export interface BranchModifier {
  id: BranchModifierId;
  label: string;
  hint: string;
  extra: string;
  /** 与之互斥的其他变式方向（对称生效） */
  conflictsWith: readonly BranchModifierId[];
  /** 与之冲突的难度调整（例如「降低一档」与「关联综合」冲突） */
  disallowedShifts?: readonly BranchDifficultyShift[];
}

export const BRANCH_MODIFIERS: readonly BranchModifier[] = [
  {
    id: 'rephrase',
    label: '同类换数',
    hint: '解法结构不变，换数值或表述',
    extra: '保持考查的知识点与解题结构不变，更换数值、字母或表述方式。',
    conflictsWith: ['reverse', 'cross_kp', 'parameter', 'case_split', 'scaffold', 'open_end'],
    disallowedShifts: [-1, 1],
  },
  {
    id: 'context',
    label: '换生活情境',
    hint: '核心原理不变，换新实际场景',
    extra: '保持核心考点与解题本质不变，替换为新的生活、实验或生产实际情境。',
    conflictsWith: [],
  },
  {
    id: 'reverse',
    label: '逆向设问',
    hint: '已知与所求互换，倒推条件',
    extra: '把原题的已知条件与所求目标互换，由结论反推条件或未知量。',
    conflictsWith: ['rephrase', 'scaffold'],
  },
  {
    id: 'trap',
    label: '易错陷阱',
    hint: '设隐含条件、单位或概念误区',
    extra: '针对本考点常见易错点设置隐含条件、单位换算或边界限制，考查审题严谨性。',
    conflictsWith: ['scaffold'],
  },
  {
    id: 'cross_kp',
    label: '关联综合',
    hint: '串联相邻知识点，加强衔接',
    extra: '在原题考点基础上结合关联知识点进行综合考查，增强知识衔接。',
    conflictsWith: ['rephrase'],
    disallowedShifts: [-1],
  },
  {
    id: 'parameter',
    label: '引入参数',
    hint: '具体数值改字母参数或范围',
    extra: '将原题中的部分具体数值改为字母参数，考查含参化简、关系表达或取值范围。',
    conflictsWith: ['rephrase'],
    disallowedShifts: [-1],
  },
  {
    id: 'case_split',
    label: '分类讨论',
    hint: '引入临界或多情形，查完备性',
    extra: '通过调整条件引入临界状态或多种可能情形，要求分类讨论完整作答。',
    conflictsWith: ['rephrase', 'scaffold'],
    disallowedShifts: [-1],
  },
  {
    id: 'scaffold',
    label: '分步拆解',
    hint: '拆成递进小问，由浅入深引导',
    extra: '将解题路径拆分为由浅入深的递进小问，通过前置铺垫引导完成核心求解。',
    conflictsWith: ['rephrase', 'reverse', 'trap', 'case_split', 'open_end'],
  },
  {
    id: 'visual',
    label: '图表结合',
    hint: '结合图像、表格或几何直观',
    extra: '融入函数图像、数据表格或几何直观关系，考查读图读表与数形结合能力。',
    conflictsWith: [],
  },
  {
    id: 'open_end',
    label: '条件开放',
    hint: '补充条件、多解或规律探究',
    extra: '设计条件开放或规律探究类设问，如补充使结论成立的条件或总结变化规律。',
    conflictsWith: ['rephrase', 'scaffold'],
    disallowedShifts: [-1],
  },
];

const MOD_BY_ID = new Map<BranchModifierId, BranchModifier>(BRANCH_MODIFIERS.map((m) => [m.id, m]));
const SHIFT_BY_VAL = new Map<BranchDifficultyShift, BranchShiftOption>(BRANCH_SHIFTS.map((s) => [s.shift, s]));

export interface BranchSelection {
  shift: BranchDifficultyShift;
  modifiers: BranchModifierId[];
}

export const DEFAULT_BRANCH_SELECTION: BranchSelection = {
  shift: 0,
  modifiers: [],
};

export function modifierById(id: BranchModifierId): BranchModifier {
  return MOD_BY_ID.get(id)!;
}

export function shiftOptionOf(shift: BranchDifficultyShift): BranchShiftOption {
  return SHIFT_BY_VAL.get(shift) ?? BRANCH_SHIFTS[1];
}

/** 判断两个变式方向是否互斥（对称）。 */
export function modifiersConflict(a: BranchModifierId, b: BranchModifierId): boolean {
  if (a === b) return false;
  const ma = MOD_BY_ID.get(a);
  const mb = MOD_BY_ID.get(b);
  return Boolean(ma?.conflictsWith.includes(b) || mb?.conflictsWith.includes(a));
}

/** 计算某个变式方向与当前选择之间的冲突详情（用于界面提示与一键替换）。 */
export function modifierConflicts(
  id: BranchModifierId,
  sel: BranchSelection,
): { shiftConflict: boolean; modifierIds: BranchModifierId[]; labels: string[] } {
  const m = MOD_BY_ID.get(id);
  if (!m) return { shiftConflict: false, modifierIds: [], labels: [] };
  const shiftConflict = Boolean(m.disallowedShifts?.includes(sel.shift));
  const modifierIds = sel.modifiers.filter((x) => modifiersConflict(id, x));
  const labels: string[] = [];
  if (shiftConflict) labels.push(shiftOptionOf(sel.shift).label);
  for (const cid of modifierIds) {
    const cm = MOD_BY_ID.get(cid);
    if (cm) labels.push(cm.label);
  }
  return { shiftConflict, modifierIds, labels };
}

/** 切换难度调整轴：自动移除与新难度冲突的变式方向。 */
export function applyShift(
  sel: BranchSelection,
  shift: BranchDifficultyShift,
): { next: BranchSelection; removed: BranchModifierId[] } {
  const kept: BranchModifierId[] = [];
  const removed: BranchModifierId[] = [];
  for (const id of sel.modifiers) {
    const m = MOD_BY_ID.get(id);
    if (m?.disallowedShifts?.includes(shift)) removed.push(id);
    else kept.push(id);
  }
  return { next: { shift, modifiers: kept }, removed };
}

/** 切换一个变式方向：若与已选项冲突，自动替换互斥项并在必要时重置难度为「保持同档」。 */
export function toggleModifier(
  sel: BranchSelection,
  id: BranchModifierId,
): { next: BranchSelection; added: boolean; replacedModifiers: BranchModifierId[]; resetShift: boolean } {
  if (sel.modifiers.includes(id)) {
    return {
      next: { shift: sel.shift, modifiers: sel.modifiers.filter((x) => x !== id) },
      added: false,
      replacedModifiers: [],
      resetShift: false,
    };
  }
  const c = modifierConflicts(id, sel);
  const kept = sel.modifiers.filter((x) => !c.modifierIds.includes(x));
  const nextShift: BranchDifficultyShift = c.shiftConflict ? 0 : sel.shift;
  return {
    next: { shift: nextShift, modifiers: [...kept, id] },
    added: true,
    replacedModifiers: c.modifierIds,
    resetShift: c.shiftConflict,
  };
}

export function shiftDifficulty(d: Difficulty, shift: BranchDifficultyShift): Difficulty {
  const i = Math.max(0, DIFFICULTIES.indexOf(d));
  return DIFFICULTIES[Math.max(0, Math.min(DIFFICULTIES.length - 1, i + shift))];
}

/** 将「难度调整 + 多选变式方向」合成为最终出题参数。 */
export function composeBranchParams(base: GenParams, sel: BranchSelection, count: number): GenParams {
  const parts: string[] = [];
  const sh = shiftOptionOf(sel.shift);
  if (sh.extra) parts.push(sh.extra);
  for (const id of sel.modifiers) {
    const m = MOD_BY_ID.get(id);
    if (m?.extra) parts.push(m.extra);
  }
  // 默认「保持同档」且未选任何变式方向时，兜底为标准同类变式
  if (!parts.length) {
    parts.push(modifierById('rephrase').extra);
  }
  const extra = parts.join('').slice(0, EXTRA_MAX);
  return {
    ...base,
    difficulty: shiftDifficulty(base.difficulty, sel.shift),
    count: Math.max(1, Math.min(5, Math.round(count) || 1)),
    extra,
  };
}

/** 面向教师的简短组合摘要（用于按钮提示与 Toast 通知）。 */
export function describeBranchSelection(sel: BranchSelection): string {
  const labels: string[] = [];
  if (sel.shift !== 0) labels.push(shiftOptionOf(sel.shift).label);
  for (const id of sel.modifiers) {
    const m = MOD_BY_ID.get(id);
    if (m) labels.push(m.label);
  }
  return labels.length ? labels.join(' + ') : '同类变式';
}

// ---------- 兼容导出（保留给外部引用或旧脚本） ----------
export type BranchPresetId = 'same' | 'harder' | 'easier' | 'context' | 'reverse';
export interface BranchPreset {
  id: BranchPresetId;
  label: string;
  hint: string;
  shift: BranchDifficultyShift;
  extra: string;
}

export const BRANCH_PRESETS: readonly BranchPreset[] = [
  { id: 'same', label: '同类换数', hint: modifierById('rephrase').hint, shift: 0, extra: modifierById('rephrase').extra },
  { id: 'harder', label: '提高一档', hint: shiftOptionOf(1).hint, shift: 1, extra: shiftOptionOf(1).extra },
  { id: 'easier', label: '降低一档', hint: shiftOptionOf(-1).hint, shift: -1, extra: shiftOptionOf(-1).extra },
  { id: 'context', label: '换生活情境', hint: modifierById('context').hint, shift: 0, extra: modifierById('context').extra },
  { id: 'reverse', label: '逆向设问', hint: modifierById('reverse').hint, shift: 0, extra: modifierById('reverse').extra },
];

export function presetParams(base: GenParams, preset: BranchPreset, count: number): GenParams {
  return {
    ...base,
    difficulty: shiftDifficulty(base.difficulty, preset.shift),
    count: Math.max(1, Math.min(5, Math.round(count) || 1)),
    extra: preset.extra,
  };
}
