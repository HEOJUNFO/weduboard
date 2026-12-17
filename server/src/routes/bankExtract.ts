import type { FastifyInstance } from 'fastify';
import { identify } from '../auth.js';
import { aiRouteTimeoutMs } from '../config.js';
import { ApiError } from '../errors.js';
import { defaultBankAiExtractor, type ArrangedQuestionItem } from '../bankImport/aiArrange.js';
import { attachCroppedFiguresToItems, extractImageViaLocalOcr, IMPORT_FIGURE_WORDS } from '../bankImport/imageFigures.js';
import { dataUrlToBuffer, type ImportedFigureRef } from '../bankImport/imageUtils.js';
import { isLocalOcrSupported } from '../bankImport/localOcr.js';
import { describeVisionCapability } from '../harness/modelRouter.js';
import { cancelJob, createJob, findByKey, finish, type Job } from '../jobs.js';
import { chatJson, isVisionNotSupportedError } from '../llm.js';
import { bankExtractSystem, bankExtractUserText } from '../prompts.js';
import { bankExtractOutputSchema, bankExtractRequestSchema } from '../schemas.js';
import { normalizeKnowledgePoints } from '../shared/knowledge.js';
import { normalizeRecognized } from '../shared/normalize.js';
import { subjectOf } from '../shared/subjects.js';
import type { Repo } from '../storage/repo.js';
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

function buildFigureForExtract(fig: ImportedFigureRef | undefined, needsFig: boolean) {
  if (fig) {
    return {
      required: true,
      image: {
        assetId: fig.assetId,
        sha: fig.sha,
        width: fig.width,
        height: fig.height,
        origin: 'board-image' as const,
        originRef: '图片识题自动裁图',
        attachedAt: Date.now(),
      },
    };
  }
  return needsFig ? { required: true } : undefined;
}

export function registerBankExtract(app: FastifyInstance, repo?: Repo) {
  app.post('/api/bank/extract', async (req, reply) => {
    const identity = identify(req);
    const body = parseBody(bankExtractRequestSchema, req.body);
    checkImageSize(body.image);

    const cap = describeVisionCapability();
    const useOcrDirectly = Boolean(body.allowLocalOcr && cap.configured && !cap.supportsVision && isLocalOcrSupported());
    ensureModelConfigured(useOcrDirectly ? 'fast' : 'vision');
    if (!useOcrDirectly && cap.configured && !cap.supportsVision && !body.allowLocalOcr) {
      throw new ApiError('VISION_NOT_SUPPORTED', cap.reason, 400);
    }

    const existing = findByKey(identity, 'bank_extract', body.requestId);
    if (existing) return waitForJob(existing);

    hitRate(identity);
    const job = createJob(identity, 'bank_extract', body.requestId, `bext_${body.requestId}`);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      cancelJob(job);
    }, aiRouteTimeoutMs());
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) cancelJob(job);
    });

    try {
      const subject = subjectOf(body.hints?.subject);
      const imageBuf = dataUrlToBuffer(body.image);
      const runOcrFallback = async () => {
        if (!repo || !imageBuf) {
          throw new ApiError('VISION_NOT_SUPPORTED', cap.reason, 400);
        }
        const knownKps = repo.listBank({ limit: 1 }).knowledgePoints;
        const ocr = await extractImageViaLocalOcr({
          repo,
          extractor: defaultBankAiExtractor,
          imageBuf,
          relPath: `${body.requestId}.jpg`,
          subject,
          grade: body.hints?.grade ?? '',
          difficulty: body.hints?.difficulty ?? '中等',
          knownKnowledgePoints: knownKps,
          preserveOriginalAnswer: true,
          ctx: { identity, signal: job.controller.signal },
        });
        return {
          items: ocr.items.map((it) => {
            const fig = it.figureRef ? ocr.figures.get(it.figureRef) : undefined;
            const needsFig = !fig && (it.needsFigure || IMPORT_FIGURE_WORDS.test(it.stem));
            const figure = buildFigureForExtract(fig, needsFig);
            return {
              type: it.type,
              stem: it.stem,
              options: it.options,
              answer: it.answer,
              answerFromImage: false,
              explanation: it.explanation,
              knowledgePoints: it.knowledgePoints,
              difficulty: body.hints?.difficulty ?? it.difficulty,
              grade: (it.grade || body.hints?.grade || '').trim().slice(0, 20),
              needsFigure: needsFig,
              ...(figure ? { figure } : {}),
              checks: it.checks ?? [],
            };
          }),
          personalInfoSuspected: false,
          personalInfoNote: '',
          usedLocalOcr: true,
        };
      };

      if (useOcrDirectly) {
        const result = await runOcrFallback();
        job.result = result;
        finish(job, 'done');
        return result;
      }

      let out;
      try {
        out = await chatJson(
          { identity, signal: job.controller.signal },
          {
            role: 'vision',
            system: bankExtractSystem(subject),
            userText: bankExtractUserText(body),
            image: body.image,
            schema: bankExtractOutputSchema,
            schemaName: 'bank_extract',
          },
        );
      } catch (e) {
        if (isVisionNotSupportedError(e) && body.allowLocalOcr && isLocalOcrSupported()) {
          const result = await runOcrFallback();
          job.result = result;
          finish(job, 'done');
          return result;
        }
        throw e;
      }

      let arranged: ArrangedQuestionItem[] = out.items.map((it) => {
        const isChoice = it.type === '单选' || it.type === '多选';
        const options = isChoice
          ? it.options.slice(0, 6).map((o, i) => ({
              label: o.label.trim().toUpperCase().replace(/[.．、]/g, '') || String.fromCharCode(65 + i),
              text: normalizeRecognized(subject, o.text),
            }))
          : [];
        return {
          type: it.type,
          stem: normalizeRecognized(subject, it.stem),
          options,
          answer: normalizeRecognized(subject, it.answer.trim() || '略'),
          answerFromSource: !!it.answerFromImage,
          explanation: normalizeRecognized(subject, it.explanation.trim() || '略'),
          knowledgePoints: normalizeKnowledgePoints(it.knowledgePoints, 4),
          difficulty: body.hints?.difficulty ?? it.difficulty,
          grade: (it.grade || body.hints?.grade || '').trim().slice(0, 20),
          subject,
          needsFigure: !!it.needsFigure,
          figureBox: it.figureBox ?? null,
          checks: it.checks ?? [],
        };
      });

      let figures = new Map<string, ImportedFigureRef>();
      if (repo && imageBuf && arranged.length > 0) {
        const attached = await attachCroppedFiguresToItems({
          repo,
          imageBuf,
          fallbackName: `${body.requestId}.jpg`,
          items: arranged,
        });
        arranged = attached.items;
        figures = attached.figures;
      }

      const items = arranged.map((it) => {
        const fig = it.figureRef ? figures.get(it.figureRef) : undefined;
        const needsFig = !fig && (it.needsFigure || IMPORT_FIGURE_WORDS.test(it.stem));
        const figure = buildFigureForExtract(fig, needsFig);
        return {
          type: it.type,
          stem: it.stem,
          options: it.options,
          answer: it.answer,
          answerFromImage: it.answerFromSource,
          explanation: it.explanation,
          knowledgePoints: it.knowledgePoints,
          difficulty: it.difficulty,
          grade: it.grade,
          needsFigure: needsFig,
          ...(figure ? { figure } : {}),
          checks: it.checks ?? [],
        };
      });

      const result = {
        items,
        personalInfoSuspected: out.personalInfoSuspected,
        personalInfoNote: out.personalInfoNote,
        usedLocalOcr: false,
      };
      job.result = result;
      finish(job, 'done');
      return result;
    } catch (e) {
      finish(job, 'failed');
      if (timedOut) throw new ApiError('JOB_TIMEOUT', '图片识别超时，请裁小图片或重试。', 504);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  });
}
