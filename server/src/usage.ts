// 内存中的用量与限额（只记元数据与令牌数，不记任何板书/题目内容）。
// 进程重启后清零；生产部署如需持久化应换成外部存储（V1）。
import { config } from './config.js';
import { ApiError } from './errors.js';

interface Counter {
  requests: number;
  modelCalls: number;
  promptTokens: number;
  completionTokens: number;
}

const zero = (): Counter => ({ requests: 0, modelCalls: 0, promptTokens: 0, completionTokens: 0 });

let day = today();
let global = zero();
const perIdentity = new Map<string, Counter>();
const minuteWindow = new Map<string, number[]>();

function today() {
  return new Date().toISOString().slice(0, 10);
}

function roll() {
  const d = today();
  if (d !== day) {
    day = d;
    global = zero();
    perIdentity.clear();
  }
}

function counter(id: string) {
  roll();
  let c = perIdentity.get(id);
  if (!c) perIdentity.set(id, (c = zero()));
  return c;
}

/** 每分钟请求速率限制（识别/出题请求）。 */
export function hitRate(identity: string) {
  const now = Date.now();
  const arr = (minuteWindow.get(identity) ?? []).filter((t) => now - t < 60_000);
  if (arr.length >= config.limits.requestsPerMinute) {
    minuteWindow.set(identity, arr);
    throw new ApiError('RATE_LIMITED', '请求过于频繁，请稍后再试。', 429);
  }
  arr.push(now);
  minuteWindow.set(identity, arr);
  counter(identity).requests++;
  global.requests++;
}

/** 每次实际调用模型前预留一次调用额度；超限则拒绝（不会外发请求）。 */
export function reserveModelCall(identity: string) {
  const c = counter(identity);
  if (c.modelCalls >= config.limits.modelCallsPerCodeDaily)
    throw new ApiError('QUOTA_EXCEEDED', '今日体验额度已用完，请明天再试或联系管理员。', 429);
  if (global.modelCalls >= config.limits.modelCallsGlobalDaily || global.promptTokens + global.completionTokens >= config.limits.tokensGlobalDaily)
    throw new ApiError('QUOTA_EXCEEDED', '平台今日总额度已用完，请明天再试。', 429);
  c.modelCalls++;
  global.modelCalls++;
}

export function recordTokens(identity: string, prompt: number, completion: number) {
  const c = counter(identity);
  c.promptTokens += prompt;
  c.completionTokens += completion;
  global.promptTokens += prompt;
  global.completionTokens += completion;
}

export function usageFor(identity: string) {
  const c = counter(identity);
  return {
    identity,
    day,
    used: { ...c },
    limits: { ...config.limits },
    remainingModelCalls: Math.max(
      0,
      Math.min(config.limits.modelCallsPerCodeDaily - c.modelCalls, config.limits.modelCallsGlobalDaily - global.modelCalls),
    ),
  };
}
