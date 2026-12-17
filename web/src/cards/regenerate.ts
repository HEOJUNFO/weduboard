import { store } from '../board/store';
import { db } from '../persistence/storage';
import { generateStream, ApiFailure, type GenerateInput } from '../ai/api';
import { uid } from '../lib/id';
import type { Question } from '../ai/types';
import { setCardQuestion } from './cardOps';
import { landQuestion } from '../figures/model';
import { normalizeExtra } from '../ai/extra';
import { assetDataUrl } from '../figures/figureAssets';
import { branchRequestOf, childQuestion } from './branch';
import { buildIndex, depthOf } from './tree';

/**
 * 题卡单题重生成：把「这一张」题卡换成另一道题（旧内容留在版本历史），不新增题卡、不改变树关系。
 * - 板书题：复用已确认的识别结果与参数，不重新识别
 * - 子题：按生成当时冻结的父题快照与参数（父题之后被编辑也不影响）
 * - 按知识点 / 综合题：按生成当时冻结的请求
 * 成功后题卡回到「待审核」。与「基于此题继续出题」（新增子分支）是两回事。
 */
export async function regenerateCard(cardId: string, signal: AbortSignal): Promise<void> {
  const card = store.getCard(cardId);
  if (!card) return;
  if (card.tutorial || store.board.tutorial) throw new ApiFailure('TUTORIAL', '演示教程的题卡是预置题，不能重生成。');
  const from = card.gen?.mode === 'branch' ? card.gen.from : undefined;
  const compose = card.gen?.mode === 'compose' ? card.gen.compose?.request : undefined;
  const bank = card.gen?.mode === 'bank' ? card.gen.bank : undefined;
  if (card.demo || (!card.source && !from && !compose && !bank)) throw new ApiFailure('NO_SOURCE', '演示题卡或无来源的题卡不能重生成。');
  const base = (card.gen?.params ?? card.source?.params)!;
  // 沿用生成时的参数与额外要求（旧题卡没有 extra → 空）
  const params = {
    ...base,
    extra: normalizeExtra(base.extra),
    type: card.question.type,
    types: [card.question.type],
    typeMix: { [card.question.type]: 1 },
    count: 1,
  };
  let input: GenerateInput;
  if (bank) {
    input = { idempotencyKey: uid('ik'), bank: { ids: bank.ids, mode: bank.mode }, params, avoidStems: [card.question.stem.slice(0, 1000)] };
  } else if (compose) {
    // 按知识点 / 综合题：沿用生成当时冻结的请求（来源题之后被编辑也不影响）
    input = { idempotencyKey: uid('ik'), compose, params, avoidStems: [card.question.stem.slice(0, 1000)] };
  } else if (from) {
    // 只有当时老师勾选过「发送题图」才再次发送（同一张图）
    const image = from.figureSent && from.figure ? ((await assetDataUrl(from.figure.assetId)) ?? undefined) : undefined;
    input = {
      idempotencyKey: uid('ik'),
      image,
      branch: branchRequestOf(from, depthOf(buildIndex(store.board.cards), cardId)),
      params,
      avoidStems: [card.question.stem.slice(0, 1000), from.question.stem.slice(0, 1000)],
    };
  } else {
    const src = card.source!;
    const image = await db.getSnapshot(src.snapshotHash).catch(() => undefined);
    input = { idempotencyKey: uid('ik'), recognitionId: src.recognitionId, image, confirmed: src.confirmed, params, avoidStems: [card.question.stem.slice(0, 1000)] };
  }
  let next: Question | null = null;
  await generateStream(input, signal, (ev) => {
    // 重生成得到的是另一道题：题图不沿用（版本历史里保留旧图），按新题干重新判断是否需要图
    if (ev.event === 'question') next = childQuestion(landQuestion(ev.data.question));
  });
  const q = next as Question | null;
  if (!q) throw new ApiFailure('EMPTY', '未生成新题，请重试。');
  setCardQuestion(cardId, q, '重生成', false);
}
