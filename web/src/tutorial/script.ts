// 演示教程的示例板书与预置结果（本地数据，不经过任何模型、不发送网络请求）。
// 示例：Rt△ABC，∠C = 90°（有直角符号），AC = 3，BC = 4，求 AB。
// 只采信写明的条件；三角形按手绘处理，其角度/长度比例不作为条件。
import { newBoard, type Board } from '../board/store';
import { fitBBox } from '../board/camera';
import { elementsBBox, textElWithSize } from '../board/geometry';
import type { BoardElement, ShapeEl, TextEl } from '../board/types';
import type { Snapshot } from '../ai/snapshot';
import type { GenParams, Question, Recognition, RecognizedRegion } from '../ai/types';
import { selectedTypes } from '../ai/typeMix';

export const TUTORIAL_BANNER = '本地演示 · 识别和出题均用预设结果';

/** 固定题干和图形，加上老师补写的边长 */
export const PROBLEM_IDS = ['tut_text_1', 'tut_text_2'];
export const FIGURE_IDS = ['tut_ac', 'tut_cb', 'tut_ba', 'tut_ra1', 'tut_ra2', 'tut_la', 'tut_lb', 'tut_lc', 'tut_l3'];
export const EXAMPLE_IDS = [...PROBLEM_IDS, ...FIGURE_IDS];
const INK = '#1d1d1f';
const BLUE = '#2b59c3';

function text(id: string, x: number, y: number, s: string, fontSize = 28, color = INK): TextEl {
  return textElWithSize({ id, kind: 'text', x, y, text: s, fontSize, color, createdAt: 0 });
}
function line(id: string, x1: number, y1: number, x2: number, y2: number, color = INK, size = 3, kind: ShapeEl['kind'] = 'line'): ShapeEl {
  return { id, kind, x1, y1, x2, y2, color, size, createdAt: 0 };
}

export const WRITE_AT = { x: 185, y: 354 };

export function sampleFour() {
  return text('tut_l4', WRITE_AT.x - 10, WRITE_AT.y - 20, '4', 34, BLUE);
}

export function writingIds(board: Board) {
  const tolerance = 34 / board.viewport.zoom;
  return board.elements.filter(el => el.id === 'tut_l4' || (el.kind === 'stroke' &&
    el.points.some(([x, y]) => Math.abs(x - WRITE_AT.x) <= tolerance && Math.abs(y - WRITE_AT.y) <= tolerance))).map(el => el.id);
}

export function exampleSelected(writing: string[], selection: ReadonlySet<string>) {
  return writing.length > 0 && [...EXAMPLE_IDS, ...writing].every(id => selection.has(id));
}

export function makeTutorialBoard(): Board {
  // 三角形顶点：C 在左下（直角），A 在上，B 在右
  const C = { x: 70, y: 420 };
  const A = { x: 70, y: 190 };
  const B = { x: 400, y: 420 };
  const els: BoardElement[] = [
    text('tut_text_1', 0, 0, '例题　如图，在 Rt△ABC 中，∠C = 90°，'),
    text('tut_text_2', 0, 40, 'AC = 3，BC = 4，求 AB 的长。'),
    line('tut_ac', A.x, A.y, C.x, C.y),
    line('tut_cb', C.x, C.y, B.x, B.y),
    line('tut_ba', B.x, B.y, A.x, A.y),
    // 直角符号
    line('tut_ra1', C.x, C.y - 24, C.x + 24, C.y - 24, BLUE, 2),
    line('tut_ra2', C.x + 24, C.y - 24, C.x + 24, C.y, BLUE, 2),
    text('tut_la', A.x - 14, A.y - 40, 'A'),
    text('tut_lb', B.x + 10, B.y - 8, 'B'),
    text('tut_lc', C.x - 34, C.y - 8, 'C'),
    text('tut_l3', A.x - 36, (A.y + C.y) / 2 - 18, '3', 28, BLUE),
  ];
  const b = newBoard('演示教程（临时白板）');
  const content = elementsBBox(els);
  // 左侧展示例题，右侧给两张题卡留出空间。
  const w = Math.max(320, Math.min(window.innerWidth - 460, 1100));
  const h = Math.max(280, window.innerHeight - (window.innerWidth < 720 ? 300 : 140));
  const vp = fitBBox(content, w, h, 40, 1.2);
  return { ...b, tutorial: true, elements: els, viewport: { ...vp, y: vp.y - 70 / vp.zoom } };
}

/** 依据实际快照分区生成「识别结果」：只描述示例板书本身。 */
export function tutorialRecognition(s: Snapshot): Recognition {
  const regions: RecognizedRegion[] = [];
  const PROBLEM = '例题：如图，在 $\\mathrm{Rt}\\triangle ABC$ 中，$\\angle C=90^\\circ$，$AC=3$，$BC=4$，求 $AB$ 的长。';
  const FIGURE = '三角形 $ABC$：顶点 $C$ 处画有直角符号；$BC$ 边旁标注 $4$；$AC$ 边旁标注 $3$。';
  const known = { confidence: 'high' as const, reason: '', question: '', candidates: [] };
  for (const r of s.regions) {
    const ids = new Set(r.elementIds);
    const hasProblem = PROBLEM_IDS.some((id) => ids.has(id));
    const hasFigure = FIGURE_IDS.some((id) => ids.has(id));
    if (hasProblem && hasFigure) regions.push({ id: r.id, kind: 'figure', content: `${PROBLEM}\n${FIGURE}`, ...known });
    else if (hasProblem) regions.push({ id: r.id, kind: 'text', content: PROBLEM, ...known });
    else if (hasFigure) regions.push({ id: r.id, kind: 'figure', content: FIGURE, ...known });
    else if (r.world.minX <= WRITE_AT.x + 40 && r.world.maxX >= WRITE_AT.x - 40 &&
      r.world.minY <= WRITE_AT.y + 40 && r.world.maxY >= WRITE_AT.y - 40)
      regions.push({ id: r.id, kind: 'text', content: '4', ...known });
  }
  return {
    recognitionId: 'tutorial_local',
    regions,
    pendingAssumptions: [],
    topics: ['勾股定理'],
    grade: '八年级',
    subject: '数学',
    summary: '∠C = 90°，AC = 3，BC = 4，求 AB',
    personalInfoSuspected: false,
    personalInfoNote: '',
  };
}

export const TUTORIAL_PARAMS = { type: '单选', count: 2 } as const;

/** 与示例板书对应的预置题目；数学已核对：√(3²+4²)=5，√(10²−6²)=8。 */
export function tutorialQuestions(s: Snapshot, p: GenParams): Question[] | string {
  if (selectedTypes(p).join('+') !== TUTORIAL_PARAMS.type || p.count !== TUTORIAL_PARAMS.count)
    return `演示只预置了 ${TUTORIAL_PARAMS.count} 道「${TUTORIAL_PARAMS.type}」题，请把题型只选「单选」、数量选为 2。`;
  const src = s.regions.map((r) => r.id);
  return [
    {
      type: '单选',
      stem: '在 $\\mathrm{Rt}\\triangle ABC$ 中，$\\angle C=90^\\circ$，$AC=3$，$BC=4$，则斜边 $AB$ 的长为（　）',
      options: [
        { label: 'A', text: '$5$' },
        { label: 'B', text: '$6$' },
        { label: 'C', text: '$7$' },
        { label: 'D', text: '$\\sqrt{7}$' },
      ],
      answer: 'A',
      explanation: '由勾股定理，$AB=\\sqrt{AC^2+BC^2}=\\sqrt{3^2+4^2}=\\sqrt{25}=5$。选项 D 是把 $4^2-3^2=7$ 误当作斜边的平方。',
      sourceRegionIds: src,
      checks: [],
      knowledgePoints: ['勾股定理'],
    },
    {
      type: '单选',
      stem: '在 $\\mathrm{Rt}\\triangle ABC$ 中，$\\angle C=90^\\circ$，斜边 $AB=10$，$AC=6$，则 $BC$ 的长为（　）',
      options: [
        { label: 'A', text: '$4$' },
        { label: 'B', text: '$6$' },
        { label: 'C', text: '$8$' },
        { label: 'D', text: '$2\\sqrt{34}$' },
      ],
      answer: 'C',
      explanation: '由勾股定理，$BC=\\sqrt{AB^2-AC^2}=\\sqrt{10^2-6^2}=\\sqrt{64}=8$。选项 D 是误用 $\\sqrt{10^2+6^2}$。',
      sourceRegionIds: src,
      checks: [],
      knowledgePoints: ['勾股定理', '已知斜边求直角边'],
    },
  ];
}
