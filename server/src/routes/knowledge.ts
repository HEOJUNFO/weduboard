// 补全知识点：为已有题目（旧题卡没有知识点）推断 1–4 个知识点。只发送题干与选项，不发送答案、图片。
// 额度、速率、超时与其他 AI 接口相同；输出按 id 对齐并规范化，未返回或无效的题目就是空列表。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { identify } from '../auth.js';
import { aiRouteTimeoutMs } from '../config.js';
import { ApiError } from '../errors.js';
import { weaveKnowledgeGraph } from '../knowledgeGraph.js';
import { chatJson } from '../llm.js';
import { KNOWLEDGE_SYSTEM, knowledgeUserText } from '../prompts.js';
import { knowledgeOutputSchema, knowledgeRequestSchema, type KnowledgeOutput, type KnowledgeRequest } from '../schemas.js';
import { normalizeKnowledgePoints } from '../shared/knowledge.js';
import type { Repo } from '../storage/repo.js';
import { hitRate } from '../usage.js';
import { ensureModelConfigured, parseBody } from './common.js';

const KgBuildRequestSchema = z.object({
  subject: z.string().max(20).optional(),
  mode: z.enum(['incremental', 'rebuild']).optional().default('incremental'),
});

/** 校验：每道输入题都要有结果、每个结果规范化后 1–4 个。返回给模型的修正意见。 */
export function makeKnowledgeValidator(req: KnowledgeRequest) {
  return (out: KnowledgeOutput): string[] => {
    const want = new Set(req.questions.map((q) => q.id));
    const got = new Set(out.items.map((i) => i.id));
    const errs: string[] = [];
    const missing = [...want].filter((id) => !got.has(id));
    if (missing.length) errs.push(`缺少这些 id 的结果：${missing.slice(0, 10).join('、')}`);
    for (const it of out.items) if (want.has(it.id) && normalizeKnowledgePoints(it.knowledgePoints).length < 1) errs.push(`id ${it.id} 至少需要 1 个知识点`);
    return errs;
  };
}

/** 按输入顺序整理结果（只保留输入里有的 id）。 */
export function alignKnowledge(req: KnowledgeRequest, out: KnowledgeOutput): { id: string; knowledgePoints: string[] }[] {
  const by = new Map(out.items.map((i) => [i.id, normalizeKnowledgePoints(i.knowledgePoints)]));
  return req.questions.map((q) => ({ id: q.id, knowledgePoints: by.get(q.id) ?? [] }));
}

export function registerKnowledge(app: FastifyInstance, repo?: Repo) {
  app.post('/api/knowledge', async (req, reply) => {
    ensureModelConfigured();
    const identity = identify(req);
    const body = parseBody(knowledgeRequestSchema, req.body);
    hitRate(identity);
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, aiRouteTimeoutMs());
    // 客户端断开（关页、取消）→ 立即中止模型调用
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) ac.abort();
    });
    try {
      const out = await chatJson({ identity, signal: ac.signal }, { role: 'fast', system: KNOWLEDGE_SYSTEM, userText: knowledgeUserText(body), schema: knowledgeOutputSchema, schemaName: 'knowledge', validate: makeKnowledgeValidator(body) });
      return { items: alignKnowledge(body, out) };
    } catch (e) {
      if (timedOut) throw new ApiError('JOB_TIMEOUT', `补全知识点超时（>${Math.round(aiRouteTimeoutMs() / 1000)} 秒，WEDUBOARD_JOB_TIMEOUT_MS），请重试或换用更快的模型。`, 504);
      if (ac.signal.aborted) throw new ApiError('JOB_CANCELLED', '已取消（页面关闭或请求被中断）。', 499);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  });

  if (repo) {
    app.post('/api/knowledge/graph/build', async (req, reply) => {
      const body = parseBody(KgBuildRequestSchema, req.body ?? {});
      const role = body.mode === 'rebuild' ? 'reasoning' : 'fast';
      ensureModelConfigured(role);
      const identity = identify(req);
      hitRate(identity);
      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, aiRouteTimeoutMs());
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) ac.abort();
      });
      try {
        return await weaveKnowledgeGraph(repo, {
          subject: body.subject ?? 'math',
          mode: body.mode,
          identity,
          signal: ac.signal,
          allowOfflineFallback: false,
        });
      } catch (e) {
        if (timedOut) throw new ApiError('JOB_TIMEOUT', `构建知识图谱超时（>${Math.round(aiRouteTimeoutMs() / 1000)} 秒），请重试或换用更快的模型。`, 504);
        if (ac.signal.aborted) throw new ApiError('JOB_CANCELLED', '已取消（页面关闭或请求被中断）。', 499);
        throw e;
      } finally {
        clearTimeout(timer);
      }
    });
  }
}
