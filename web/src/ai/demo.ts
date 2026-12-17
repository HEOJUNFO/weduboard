// 演示数据：仅用于在未配置模型时查看题卡界面。与任何板书内容无关，不是识别结果。
import type { Question } from './types';

export const DEMO_QUESTIONS: Question[] = [
  {
    type: '单选',
    stem: '【演示数据，非识别结果】一次函数 $y=kx+1$ 的图象经过点 $(1,3)$，则 $k$ 的值为（　）',
    options: [
      { label: 'A', text: '$1$' },
      { label: 'B', text: '$2$' },
      { label: 'C', text: '$3$' },
      { label: 'D', text: '$4$' },
    ],
    answer: 'B',
    explanation: '把 $(1,3)$ 代入 $y=kx+1$，得 $3=k+1$，所以 $k=2$。',
    sourceRegionIds: [],
    checks: [{ kind: 'other', message: '这是内置演示题，不来自你的板书，也未经任何模型生成。' }],
    knowledgePoints: ['一次函数解析式'],
  },
  {
    type: '填空',
    stem: '【演示数据，非识别结果】在 $\\triangle ABC$ 中，已知 $\\angle C=90^\\circ$，$AC=3$，$BC=4$，则 $AB=$ ____。',
    options: [],
    answer: '$5$',
    explanation: '由勾股定理，$AB=\\sqrt{AC^2+BC^2}=\\sqrt{9+16}=5$。',
    sourceRegionIds: [],
    checks: [{ kind: 'other', message: '这是内置演示题，不来自你的板书，也未经任何模型生成。' }],
    knowledgePoints: ['勾股定理'],
  },
];
