// 试卷篮操作：从白板把题卡加入「当前试卷」（没有试卷时自动新建一份）。规则见 basket.ts。
import { store } from '../board/store';
import type { QuestionCard } from '../cards/types';
import { askChoice } from '../ui/ChoiceDialog';
import { addItems, checkAdd, createPaper, initPapers, paperStore } from './paperStore';

type Notify = (m: string, k?: 'info' | 'error') => void;

export async function ensurePaper(): Promise<boolean> {
  await initPapers();
  const st = paperStore.get();
  if (st.status !== 'ready') return false;
  if (!st.paper) await createPaper();
  return !!paperStore.get().paper;
}

export async function addCardsToPaper(cards: QuestionCard[], notify: Notify): Promise<number> {
  const board = store.board;
  if (board.tutorial) {
    notify('演示教程的临时白板不能组卷，请退出教程后再试', 'error');
    return 0;
  }
  const created = !paperStore.get().paper;
  if (!(await ensurePaper())) {
    notify('无法读取本机试卷，请稍后重试', 'error');
    return 0;
  }
  const paper = paperStore.get().paper!;
  const fresh: QuestionCard[] = [];
  for (const c of cards) {
    const chk = checkAdd(paper, c, board);
    if (chk.kind === 'blocked') {
      notify(chk.reason, 'error');
      return 0;
    }
    if (chk.kind === 'already') continue;
    if (chk.kind === 'sameStem' && cards.length === 1) {
      const v = await askChoice({
        title: '题干与卷中一道题相同',
        message: `本卷第 ${chk.no} 题的题干与这张题卡完全相同，仍要再加入一次吗？`,
        options: [{ value: 'yes', label: '仍然加入', kind: 'primary' }],
      });
      if (v !== 'yes') return 0;
    } else if (chk.kind === 'sameStem') continue;
    fresh.push(c);
  }
  if (!fresh.length) {
    notify(cards.length === 1 ? '这张题卡已在本卷中' : '这些题卡都已在本卷中（或题干与卷中题相同）');
    return 0;
  }
  addItems(fresh, board);
  const after = paperStore.get().paper!;
  notify(`${created ? `已新建试卷「${after.title}」，并` : '已'}加入 ${fresh.length} 题（本卷共 ${after.items.length} 题）`);
  return fresh.length;
}
