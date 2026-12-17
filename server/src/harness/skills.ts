// 教研专属技能库（Pedagogical Skills）：内置高频教研套路 + 用户自定义沉淀技能合并视图。
import type { HarnessStore } from './store.js';

export interface PedagogicalSkill {
  id: string;
  name: string;
  subject: string;
  description: string;
  category: 'variant' | 'exam' | 'bank' | 'figure';
  defaultPrompt: string;
  promptRules: string;
  preferredMode: 'board_drafts' | 'paper_blueprint' | 'bank_curate';
  requireFigure?: boolean;
  builtin: boolean;
}

export const BUILTIN_SKILLS: readonly PedagogicalSkill[] = [
  {
    id: 'skill_ladder_variant',
    name: '三档阶梯同类变式',
    subject: 'all',
    category: 'variant',
    description: '基于当前板书或选中题卡，依次生成「基础巩固 → 中等变式 → 综合拔高」3 道阶梯题',
    defaultPrompt: '围绕当前板书核心考点，生成基础、中等、提高三档递进变式各 1 道，保持母题本质模型不变',
    promptRules:
      '第 1 题为基础模型直接巩固；第 2 题改变设问方向或引入一处隐含条件；第 3 题设为逆向设问或分类讨论拔高。三题梯度分明，绝不机械只换数字。',
    preferredMode: 'board_drafts',
    builtin: true,
  },
  {
    id: 'skill_mistake_isomorph',
    name: '错题同构再生（防背答案）',
    subject: 'all',
    category: 'variant',
    description: '彻底更换情境与字母标注，但精准保留原题的易错陷阱与核心推理链条',
    defaultPrompt: '基于当前板书或题库易错题，生成 2 道更换背景情境但保留相同易错陷阱的同构巩固题',
    promptRules:
      '必须更换原题背景描述、几何顶点字母或物理情境及数值，使学生无法靠背诵原答案选对，但解题所需的易错辨析点（如定义域限制、多解舍去、单位换算、隐含条件）与原题严格同构。',
    preferredMode: 'board_drafts',
    builtin: true,
  },
  {
    id: 'skill_synthesis_boss',
    name: '多考点融合压轴大题',
    subject: 'all',
    category: 'variant',
    description: '融合当前板书与题库相关考点，构造带 (1)(2) 递进小问的综合解答压轴题并配图',
    defaultPrompt: '将当前板书考点融合成 1 道包含第(1)(2)递进小问的综合解答压轴题，并自动构建规范题图',
    promptRules:
      '题型必须为解答题，包含至少两小问：第(1)小问为基础求值或定性判断作铺垫，第(2)小问在第(1)问结论基础上做动态探究或综合应用；解析需严格标明每小问分步给分点。',
    preferredMode: 'board_drafts',
    requireFigure: true,
    builtin: true,
  },
  {
    id: 'skill_quick_quiz_paper',
    name: '45 分钟随堂小测组卷（100 分）',
    subject: 'all',
    category: 'exam',
    description: '自动检索本学科题库与近期板书好题，缺口题型经盲算闭环补出并配图，组装成 100 分试卷草稿',
    defaultPrompt: '结合当前板书主题与本地题库，组一份 45 分钟、总分 100 分的随堂检测卷（单选+填空+解答，由易到难）',
    promptRules:
      '优先复用题库与板书中已核对的优质题目，缺失的题型与难度档位自动补齐；整卷总分严格凑满 100 分，按单选→填空→解答顺序编排。',
    preferredMode: 'paper_blueprint',
    builtin: true,
  },
  {
    id: 'skill_board_to_bank',
    name: '板书好题精选入库提案',
    subject: 'all',
    category: 'bank',
    description: '扫描当前板书上的题卡，整理知识点标签并生成待入库精选清单预览',
    defaultPrompt: '扫描当前板书上的题卡，筛选整理出一批结构完整、适合归档进本地题库的题目清单',
    promptRules: '优先挑选当前板书上已审核或内容完整的题卡，确保知识点标签规范齐全，供老师一键确认归档。',
    preferredMode: 'bank_curate',
    builtin: true,
  },
];

export function listMergedSkills(store: HarnessStore, subject?: string): PedagogicalSkill[] {
  const custom = store.listCustomSkills(subject).map<PedagogicalSkill>((c) => ({
    id: c.id,
    name: c.name,
    subject: c.subject,
    category: 'variant',
    description: c.description || c.spec.promptRules.slice(0, 60),
    defaultPrompt: `按「${c.name}」规范执行命题：${c.description || c.spec.promptRules.slice(0, 50)}`,
    promptRules: c.spec.promptRules,
    preferredMode: 'board_drafts',
    requireFigure: c.spec.requireFigure,
    builtin: false,
  }));
  const builtins = BUILTIN_SKILLS.filter((s) => !subject || subject === 'all' || s.subject === 'all' || s.subject === subject);
  return [...builtins, ...custom];
}

export function findSkillById(store: HarnessStore, skillId: string | undefined): PedagogicalSkill | null {
  if (!skillId) return null;
  return listMergedSkills(store).find((s) => s.id === skillId) ?? null;
}
