import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { authRequired, identify } from '../auth.js';
import { SERVER_ROOT, missingModelEnv } from '../config.js';
import { ApiError } from '../errors.js';
import { describeVisionCapability, effectiveSelfCheck, isAnyModelConfigured, resolveModelEndpoint } from '../harness/modelRouter.js';
import { cancelJob, getJob } from '../jobs.js';
import { subscribeModelActivity } from '../modelActivity.js';
import { usageFor } from '../usage.js';

function readPackageVersion(): string {
  const candidates: string[] = [];
  if (typeof import.meta.url === 'string' && import.meta.url.startsWith('file:')) {
    const here = dirname(fileURLToPath(import.meta.url));
    candidates.push(resolve(here, '..', '..', '..', 'package.json'), resolve(here, '..', '..', 'package.json'));
  }
  candidates.push(resolve(SERVER_ROOT, '..', 'package.json'), resolve(SERVER_ROOT, 'package.json'));
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim()) return parsed.version.trim();
    } catch {
      /* ignore */
    }
  }
  return '0.0.0';
}

export const VERSION = readPackageVersion();

export function registerMisc(app: FastifyInstance, version = VERSION) {
  // 健康检查：不触发任何模型调用
  app.get('/api/health', async () => {
    const configured = isAnyModelConfigured();
    const def = resolveModelEndpoint('default');
    const vis = resolveModelEndpoint('vision');
    const rea = resolveModelEndpoint('reasoning');
    const fst = resolveModelEndpoint('fast');
    const img = resolveModelEndpoint('image');
    return {
      ok: true,
      modelConfigured: configured,
      imageModelConfigured: Boolean(img),
      authRequired: authRequired(),
      missingEnv: configured ? [] : missingModelEnv(),
      selfCheck: effectiveSelfCheck(),
      activeModel: def ? { providerName: def.providerName, model: def.model, source: def.source } : null,
      slots: {
        vision: vis ? `${vis.providerName} · ${vis.model}` : null,
        reasoning: rea ? `${rea.providerName} · ${rea.model}` : null,
        fast: fst ? `${fst.providerName} · ${fst.model}` : null,
        image: img ? `${img.providerName} · ${img.model}` : null,
      },
      visionCapability: describeVisionCapability(),
      version,
    };
  });

  const streams = new Set<() => void>();
  app.addHook('preClose', async () => {
    for (const close of streams) close();
  });
  app.get('/api/usage/live', async (req, reply) => {
    const identity = identify(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    const unsubscribe = subscribeModelActivity(identity, (value) => {
      if (!res.destroyed) res.write(`data: ${JSON.stringify(value)}\n\n`);
    });
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    const close = () => {
      if (!streams.delete(close)) return;
      clearInterval(ping);
      unsubscribe();
      res.end();
    };
    streams.add(close);
    res.once('close', close);
  });

  app.get('/api/usage', async (req) => usageFor(identify(req)));

  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (req) => {
    const identity = identify(req);
    const job = getJob(req.params.id);
    if (!job || job.identity !== identity) throw new ApiError('JOB_NOT_FOUND', '任务不存在或已过期。', 404);
    cancelJob(job);
    return { ok: true, status: job.status };
  });
}
