export type ErrorCode =
  | 'MODEL_NOT_CONFIGURED'
  | 'IMAGE_MODEL_NOT_CONFIGURED'
  | 'VISION_NOT_SUPPORTED'
  | 'ACCESS_CODE_REQUIRED'
  | 'ACCESS_CODE_INVALID'
  | 'FORBIDDEN'
  | 'BAD_REQUEST'
  | 'IMAGE_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'MODEL_TIMEOUT'
  | 'MODEL_UPSTREAM_ERROR'
  | 'MODEL_IDLE_TIMEOUT'
  | 'MODEL_UPSTREAM_CANCELED'
  | 'MODEL_OUTPUT_TRUNCATED'
  | 'MODEL_EMPTY_OUTPUT'
  | 'SCHEMA_INVALID'
  | 'JOB_CANCELLED'
  | 'JOB_NOT_FOUND'
  | 'JOB_TIMEOUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'STORAGE_ERROR'
  | 'INTERNAL';

export class ApiError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public status = 400,
    public detail?: unknown,
  ) {
    super(message);
  }
  toBody() {
    return { error: { code: this.code, message: this.message, ...(this.detail !== undefined ? { detail: this.detail } : {}) } };
  }
}

export function notConfiguredError(missing: string[]) {
  return new ApiError(
    'MODEL_NOT_CONFIGURED',
    `尚未配置服务端模型。请在 server/.env 中填写 ${missing.join('、')} 后重启后端。`,
    503,
    { missingEnv: missing },
  );
}

export function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'AbortError' || (e as { code?: string }).code === 'ABORT_ERR');
}
