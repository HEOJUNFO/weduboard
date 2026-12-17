import type { z } from 'zod';
import { config, missingModelEnv } from '../config.js';
import { ApiError, notConfiguredError } from '../errors.js';
import { resolveModelEndpoint } from '../harness/modelRouter.js';
import type { ModelRole } from '../harness/store.js';

export function ensureModelConfigured(role: ModelRole = 'default') {
  if (resolveModelEndpoint(role)) return;
  throw notConfiguredError(missingModelEnv());
}

export function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new ApiError(
      'BAD_REQUEST',
      '请求格式不正确。',
      400,
      r.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`),
    );
  }
  return r.data;
}

export function checkImageSize(dataUrl: string | undefined) {
  if (!dataUrl) return;
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bytes = Math.floor((b64.length * 3) / 4);
  if (bytes > config.maxImageBytes)
    throw new ApiError('IMAGE_TOO_LARGE', `选区快照过大（${Math.round(bytes / 1024)} KB），请缩小圈选范围后重试。`, 413);
}
