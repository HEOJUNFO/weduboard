// ⌘K 备课教研编排台（Orchestrator & Pedagogical Skills）：
// 支持一键运行教研技能包或自然语言跨模块编排（板书 + 题库 + 自动配图 + 试卷蓝图），严格遵循 Staging 预览确认后才落盘。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FigureResponse } from '../ai/api';
import type { Question } from '../ai/types';
import { bulkPutBankQuestions } from '../bank/api';
import type { BankQuestion } from '../bank/types';
import { elementsBBox } from '../board/geometry';
import { store } from '../board/store';
import { useStore } from '../board/useStore';
import { makeCards } from '../cards/cardOps';
import { createPaper, initPapers, itemFromQuestionDirect, newPaper, updatePaper } from '../exam/paperStore';
import { materializeAutoFigure } from '../figures/ai/autoAttach';
import { landQuestion } from '../figures/model';
import { uid } from '../lib/id';
import { SUBJECTS } from '../subjects/subjects';
import { excerptMath } from '../ui/excerpt';
import { Icon } from '../ui/icons';
import { MathText } from '../ui/MathText';
import { ui, useUi } from '../ui/uiStore';
import {
  deleteCustomSkill,
  getHarnessCatalog,
  saveCustomSkill,
  type BuiltinSkillInfo,
  type HarnessRunView,
} from './api';
import { useTeachingContexts } from './contextStore';
import { harnessRunStore, useHarnessRun } from './runStore';

interface Props {
  aiReady: { ok: boolean; reason?: string };
  onClose: () => void;
  notify: (msg: string, kind?: 'info' | 'error') => void;
}

type WireQuestion = Question & { _autoFigure?: FigureResponse };

export function CommandBar({ aiReady, onClose, notify }: Props) {
  const board = useStore((s) => s.board);
  const u = useUi();
  const { active: activeContext } = useTeachingContexts(board.subject);
  const run = useHarnessRun();

  const [skills, setSkills] = useState<BuiltinSkillInfo[]>([]);
  const [recentRuns, setRecentRuns] = useState<HarnessRunView[]>([]);
  const [selectedSkillId, setSelectedSkillId] = useState<string>(() => run.skillId);
  const [goal, setGoal] = useState(() => run.goal);
  const [adopting, setAdopting] = useState(false);

  const running = run.running;
  const steps = run.steps;
  const proposal = run.proposal;

  // 保存自定义技能内联表单
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillRules, setNewSkillRules] = useState('');

  const inputRef = useRef<HTMLInputElement>(null);

  const loadCatalog = useCallback(async () => {
    try {
      const res = await getHarnessCatalog(board.subject);
      setSkills(res.skills);
      setRecentRuns(res.recentRuns);
    } catch {
      /* ignore catalog load error when offline */
    }
  }, [board.subject]);

  useEffect(() => {
    harnessRunStore.markSeen();
    void loadCatalog();
    setTimeout(() => inputRef.current?.focus(), 30);
  }, [loadCatalog]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // 运行中也允许 Esc 收起到后台继续执行，不会中断任务
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSelectSkill = (s: BuiltinSkillInfo) => {
    setSelectedSkillId(s.id);
    setGoal(s.defaultPrompt);
    harnessRunStore.setDraft(s.defaultPrompt, s.id);
    inputRef.current?.focus();
  };

  const handleRun = async (overrideGoal?: string, overrideSkillId?: string) => {
    const effectiveGoal = (overrideGoal ?? goal).trim();
    if (!effectiveGoal) {
      notify('请输入备课任务指令，或点击下方教研技能卡片', 'error');
      return;
    }
    if (!aiReady.ok) {
      notify(aiReady.reason ?? '请先配置 AI 模型', 'error');
      ui.openSettings('models');
      return;
    }

    const effSkill = overrideSkillId ?? (selectedSkillId || undefined);
    setGoal(effectiveGoal);
    if (overrideSkillId !== undefined) setSelectedSkillId(overrideSkillId);

    void harnessRunStore.start(
      {
        goal: effectiveGoal,
        skillId: effSkill,
        boardId: board.id,
        subject: board.subject,
        grade: board.subject === 'chemistry' ? '九年级' : '八年级',
        selectedCardIds: u.cardSel.length ? u.cardSel : undefined,
      },
      notify,
      () => void loadCatalog(),
    );
  };

  const handleAdopt = async () => {
    if (!proposal || adopting) return;
    setAdopting(true);
    try {
      if (proposal.kind === 'board_drafts' && proposal.questions?.length) {
        const materialized: Question[] = [];
        for (const rawQ of proposal.questions as WireQuestion[]) {
          const { _autoFigure, ...cleanQ } = rawQ;
          const landed = landQuestion(cleanQ);
          const withFig = await materializeAutoFigure(landed, _autoFigure);
          materialized.push(withFig);
        }
        const anchor =
          board.elements.length > 0
            ? elementsBBox(board.elements)
            : {
                minX: board.viewport.x + 120,
                minY: board.viewport.y + 120,
                maxX: board.viewport.x + 280,
                maxY: board.viewport.y + 240,
              };
        const cards = makeCards(
          materialized.map((q) => ({ question: q, reviewed: false })),
          anchor,
          {},
        );
        store.addCards(cards);
        ui.setExamOpen(false);
        harnessRunStore.clearProposal();
        notify(`已将 ${cards.length} 道审校题目（待核对）放置到当前白板`);
        onClose();
        return;
      }

      if (proposal.kind === 'paper_blueprint' && proposal.paperDraft) {
        await initPapers();
        const draft = proposal.paperDraft;
        const base = newPaper(draft.title || '随堂小测');
        const builtItems = [];
        for (const rawIt of draft.items as {
          question: Question;
          autoFigure?: FigureResponse;
          score: number;
          sourceLabel: string;
        }[]) {
          const landed = landQuestion(rawIt.question);
          const withFig = await materializeAutoFigure(landed, rawIt.autoFigure);
          const item = itemFromQuestionDirect(withFig, false);
          builtItems.push({
            ...item,
            score: rawIt.score,
            source: {
              ...item.source,
              boardTitle: rawIt.sourceLabel || '教研编排台',
            },
          });
        }
        await createPaper({
          ...base,
          title: draft.title,
          subtitle: draft.subtitle,
          durationMin: draft.durationMinutes,
          items: builtItems,
        });
        updatePaper((p) => ({ ...p, title: draft.title, subtitle: draft.subtitle, durationMin: draft.durationMinutes }));
        ui.setExamOpen(true);
        harnessRunStore.clearProposal();
        notify(`已创建新试卷草稿「${draft.title}」（共 ${builtItems.length} 题），已打开组卷工作台`);
        onClose();
        return;
      }

      if (proposal.kind === 'bank_curate' && proposal.questions?.length) {
        const now = Date.now();
        const items: BankQuestion[] = proposal.questions.map((q) => ({
          id: uid('bq_'),
          origin: 'own',
          subject: board.subject,
          grade: board.subject === 'chemistry' ? '九年级' : '八年级',
          type: q.type,
          difficulty: '中等',
          reviewed: false,
          tags: ['教研台精选'],
          source: { origin: 'board', boardId: board.id, boardTitle: board.title },
          question: landQuestion(q),
          usageCount: 0,
          createdAt: now,
          updatedAt: now,
        }));
        const res = await bulkPutBankQuestions(items);
        ui.setBankOpen(true);
        harnessRunStore.clearProposal();
        notify(`已归档 ${res.added + res.updated} 道题目至本地题库`);
        onClose();
      }
    } catch (e) {
      notify(`采纳失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setAdopting(false);
    }
  };

  const handleSaveSkill = async () => {
    if (!newSkillName.trim() || !newSkillRules.trim()) {
      notify('请填写技能名称与命题规范说明', 'error');
      return;
    }
    try {
      await saveCustomSkill({
        name: newSkillName.trim(),
        subject: board.subject,
        description: newSkillRules.trim().slice(0, 80),
        promptRules: newSkillRules.trim(),
      });
      setNewSkillName('');
      setNewSkillRules('');
      setCreatingSkill(false);
      await loadCatalog();
      notify('已保存为自定义教研技能');
    } catch (e) {
      notify(`保存技能失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  return (
    <div className="choice-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmd-modal" role="dialog" aria-label="教研任务编排台">
        <form
          className="cmd-input-bar"
          onSubmit={(e) => {
            e.preventDefault();
            if (!running) void handleRun();
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--accent)' }}>
            <Icon name="spark" size={17} />
          </span>
          <input
            ref={inputRef}
            value={goal}
            disabled={running}
            onChange={(e) => {
              setGoal(e.target.value);
              harnessRunStore.setDraft(e.target.value);
            }}
            placeholder={`向${SUBJECTS[board.subject].label}教研台下达目标：如「结合题库出一份 45 分钟一次函数 100 分小测并配图」…`}
          />
          {running ? (
            <div className="cmd-run-actions">
              <button type="button" className="btn-plain btn-sm" onClick={onClose} title="收起弹窗，编排任务在后台继续执行">
                后台执行
              </button>
              <button type="button" className="link-btn danger" onClick={() => harnessRunStore.stop()}>
                停止
              </button>
            </div>
          ) : (
            <button type="submit" className="btn-primary btn-sm">
              执行编排
            </button>
          )}
        </form>

        <div className="cmd-body">
          <div className="sec-head" style={{ fontSize: 12, color: 'var(--ink-3)' }}>
            <span>
              当前上下文：{SUBJECTS[board.subject].label}
              {u.cardSel.length ? ` · 已框选 ${u.cardSel.length} 张题卡` : ''}
              {activeContext ? ` · 已挂载护栏「${activeContext.name}」` : ' · 未设进度护栏'}
            </span>
            <button type="button" className="link-btn" onClick={() => setCreatingSkill((v) => !v)}>
              {creatingSkill ? '收起新建技能' : '＋ 沉淀自定义教研技能'}
            </button>
          </div>

          {creatingSkill && (
            <div className="harness-card">
              <h4>沉淀本组专属命题技能</h4>
              <div className="harness-form-stack">
                <input
                  className="ui-input"
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                  placeholder="技能名称（如：中考新定义阅读理解题 / 几何动点最值专练）"
                />
                <textarea
                  className="ui-input"
                  rows={2}
                  value={newSkillRules}
                  onChange={(e) => setNewSkillRules(e.target.value)}
                  placeholder="命题与校验规范（如：先给出一个初中生可理解的新概念定义，分两小问由浅入深设问，标明采分点）"
                />
                <div className="harness-actions">
                  <button type="button" className="btn-primary btn-sm" onClick={() => void handleSaveSkill()}>
                    保存技能卡片
                  </button>
                </div>
              </div>
            </div>
          )}

          {!running && !proposal && (
            <>
              <div>
                <div className="muted small" style={{ marginBottom: 6 }}>
                  教研技能包（点击填入指令，或双击直接运行）
                </div>
                <div className="skill-grid">
                  {skills.map((s) => (
                    <div
                      key={s.id}
                      role="button"
                      tabIndex={0}
                      className={`skill-card ${selectedSkillId === s.id ? 'is-selected' : ''}`}
                      onClick={() => handleSelectSkill(s)}
                      onDoubleClick={() => void handleRun(s.defaultPrompt, s.id)}
                      onKeyDown={(e) => e.key === 'Enter' && handleSelectSkill(s)}
                    >
                      <div className="sec-head">
                        <strong>{s.name}</strong>
                        {!s.builtin && (
                          <button
                            type="button"
                            className="link-btn danger"
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteCustomSkill(s.id).then(() => loadCatalog());
                            }}
                          >
                            删
                          </button>
                        )}
                      </div>
                      <span>{s.description}</span>
                    </div>
                  ))}
                </div>
              </div>

              {recentRuns.length > 0 && (
                <div>
                  <div className="muted small" style={{ marginBottom: 4 }}>
                    最近 Harness 运行记录
                  </div>
                  <div className="prov-list">
                    {recentRuns.slice(0, 3).map((r) => (
                      <div key={r.id} className="prov-item">
                        <div>
                          <strong>{r.goal}</strong>
                          <small>
                            状态：{r.status === 'done' ? '已完成' : r.status === 'cancelled' ? '已取消' : r.status}
                            {typeof r.stats?.repairedCount === 'number' && r.stats.repairedCount > 0
                              ? ` · Verifier 修题 ${r.stats.repairedCount} 次`
                              : ''}
                            {typeof r.stats?.figuredCount === 'number' && r.stats.figuredCount > 0
                              ? ` · 自动配图 ${r.stats.figuredCount} 道`
                              : ''}
                          </small>
                        </div>
                        {r.proposal && (
                          <button type="button" className="btn-plain btn-sm" onClick={() => harnessRunStore.setProposal(r.proposal)}>
                            查看提案
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {!running && run.error && (
            <div className="notice err" role="alert">
              <strong>上次编排任务失败：</strong>
              {run.error}
            </div>
          )}

          {steps.length > 0 && (
            <div className="run-trace">
              <strong style={{ fontSize: 12.5 }}>{running ? '正在执行教研工具与审校闭环…' : '执行轨迹'}</strong>
              {steps.map((st, idx) => (
                <div key={idx} className="run-step">
                  <span className="run-step-dot" />
                  <span>{st.message}</span>
                </div>
              ))}
            </div>
          )}

          {proposal && (
            <div className="proposal-box">
              <div className="sec-head">
                <strong>待确认变更提案（Staging 预览）</strong>
                <span className="muted small">
                  {proposal.stats?.repairedCount ? `盲算自修 ${proposal.stats.repairedCount} 次 · ` : ''}
                  {proposal.stats?.figuredCount ? `自动配图 ${proposal.stats.figuredCount} 道` : '已通过护栏审校'}
                </span>
              </div>
              <div style={{ fontSize: 13 }}>{proposal.summary}</div>

              <div className="proposal-q-list">
                {proposal.kind === 'paper_blueprint' && proposal.paperDraft
                  ? proposal.paperDraft.items.map((it, idx) => (
                      <div key={idx} className="proposal-q-item">
                        <div className="proposal-q-meta">
                          <span>第 {idx + 1} 题</span>
                          <span>[{it.question.type}]</span>
                          <span>{it.score} 分</span>
                          <span>· {it.sourceLabel}</span>
                        </div>
                        <MathText className="proposal-q-stem" text={excerptMath(it.question.stem, 240)} />
                        {it.question.options?.length > 0 && (
                          <div className="proposal-q-opts">
                            {it.question.options.slice(0, 6).map((opt, oi) => (
                              <span key={oi} className="proposal-q-opt">
                                <span className="q-opt-label">{opt.label}.</span>
                                <MathText as="span" text={opt.text} />
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))
                  : (proposal.questions ?? []).map((q, idx) => (
                      <div key={idx} className="proposal-q-item">
                        <div className="proposal-q-meta">
                          <span>候选 {idx + 1}</span>
                          <span>[{q.type}]</span>
                          {q.knowledgePoints?.length > 0 && <span>· {q.knowledgePoints.join('、')}</span>}
                        </div>
                        <MathText className="proposal-q-stem" text={excerptMath(q.stem, 240)} />
                        {q.options?.length > 0 && (
                          <div className="proposal-q-opts">
                            {q.options.slice(0, 6).map((opt, oi) => (
                              <span key={oi} className="proposal-q-opt">
                                <span className="q-opt-label">{opt.label}.</span>
                                <MathText as="span" text={opt.text} />
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
              </div>

              <div className="harness-actions">
                <button type="button" className="btn-plain btn-sm" disabled={adopting} onClick={() => harnessRunStore.clearProposal()}>
                  放弃提案
                </button>
                <button type="button" className="btn-primary btn-sm" disabled={adopting} onClick={() => void handleAdopt()}>
                  {adopting
                    ? '正在落地与渲染题图…'
                    : proposal.kind === 'paper_blueprint'
                      ? '采纳为新试卷并打开组卷台'
                      : proposal.kind === 'bank_curate'
                        ? '确认批量归档入题库'
                        : '采纳到当前白板（待核对）'}
                </button>
              </div>
            </div>
          )}
        </div>
        <footer className="cmd-foot">
          <span>{running ? '可随时按 Esc 或点击空白处转入后台继续编排' : '支持结合当前白板题卡、本地题库与教学进度护栏多步编排'}</span>
          <span>
            <kbd className="tb-kbd">↵</kbd> 执行 · <kbd className="tb-kbd">Esc</kbd> {running ? '转后台' : '关闭'}
          </span>
        </footer>
      </div>
    </div>
  );
}
