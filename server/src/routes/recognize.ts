import { normalizeRecognized } from '../shared/normalize.js';
import type { FastifyInstance } from 'fastify';
import { identify } from '../auth.js';
import { aiRouteTimeoutMs, config } from '../config.js';
import { ApiError } from '../errors.js';
import { cancelJob, createJob, findByKey, finish, type Job } from '../jobs.js';
import { chatJson } from '../llm.js';
import { recognizeSystem, recognizeUserText } from '../prompts.js';
import { recognitionOutputSchema, recognizeRequestSchema } from '../schemas.js';
import { hitRate } from '../usage.js';
import { checkImageSize, ensureModelConfigured, parseBody } from './common.js';

function waitForJob(job: Job): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const tick = setInterval(() => {
      if (job.status === 'running') return;
      clearInterval(tick);
      if (job.status === 'done') resolve(job.result);
      else reject(new ApiError('JOB_CANCELLED', '该识别请求已结束，请重新识别。', 409));
    }, 300);
  });
}

export function registerRecognize(app: FastifyInstance) {
  app.post('/api/recognize', async (req, reply) => {
    ensureModelConfigured('vision');
    const identity = identify(req);
    const body = parseBody(recognizeRequestSchema, req.body);
    checkImageSize(body.image);

    // 幂等：同一 requestId 不重复调用模型
    const existing = findByKey(identity, 'recognize', body.requestId);
    if (existing) return waitForJob(existing);

    hitRate(identity);
    const job = createJob(identity, 'recognize', body.requestId, `rec_${body.requestId}`);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      cancelJob(job);
    }, aiRouteTimeoutMs());
    // 客户端断开（关页、取消）→ 立即中止模型调用
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) cancelJob(job);
    });

    try {
      const out = await chatJson(
        { identity, signal: job.controller.signal },
        { role: 'vision', system: recognizeSystem(body.hints?.subject), userText: recognizeUserText(body), image: body.image, schema: recognitionOutputSchema, schemaName: 'board_recognition' },
      );
      const result = {
        recognitionId: job.id,
        regions: out.regions.map((r) => ({
          ...r,
          // 学科规范化（化学式 0/O 与大小写、物理单位写法）；老师选的学科优先，没有时用模型判断的学科
          content: normalizeRecognized(body.hints?.subject || out.subject, r.content),
          candidates: r.candidates.map((c) => normalizeRecognized(body.hints?.subject || out.subject, c)),
          reason: r.confidence === 'low' && !r.reason ? '模型未说明原因，请核对' : r.reason,
        })),
        pendingAssumptions: out.pendingAssumptions.map((p, i) => ({ id: `pa${i + 1}`, ...p })),
        topics: out.topics,
        grade: out.grade,
        subject: out.subject,
        summary: out.summary,
        personalInfoSuspected: out.personalInfoSuspected,
        personalInfoNote: out.personalInfoNote,
      };
      job.result = result;
      finish(job, 'done');
      return result;
    } catch (e) {
      finish(job, 'failed');
      if (timedOut) throw new ApiError('JOB_TIMEOUT', '识别超时，请重试或缩小圈选范围。', 504);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  });
}
