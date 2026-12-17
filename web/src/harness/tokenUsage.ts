import type { TokenPrice, TokenUsageRow } from './api';

export const units = [
  { value: '', label: '原始值', scale: 1 },
  { value: 'K', label: 'K', scale: 1e3 },
  { value: 'M', label: 'M', scale: 1e6 },
  { value: 'B', label: 'B', scale: 1e9 },
  { value: '千', label: '千', scale: 1e3 },
  { value: '万', label: '万', scale: 1e4 },
  { value: '百万', label: '百万', scale: 1e6 },
  { value: '亿', label: '亿', scale: 1e8 },
];

export const format = new Intl.NumberFormat('zh-CN').format;
const compact = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format;
const amount = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format;

export function formatTokens(tokens: number, unit: string) {
  const scale = units.find((u) => u.value === unit)?.scale;
  if (!scale || scale === 1) return format(tokens);
  const n = tokens / scale;
  return (n > 0 && n < 0.001 ? '<0.001' : compact(n)) + ' ' + unit;
}

export function money(n: number, currency: TokenPrice['currency']) {
  const symbol = currency === 'USD' ? '$' : '¥';
  return n > 0 && n < 0.000001 ? '<' + symbol + '0.000001' : symbol + amount(n);
}

export function estimate(row: TokenUsageRow) {
  const price = row.customPrice ?? row.reference;
  const split = row.inputTokens + row.outputTokens;
  if (!price || row.calls === row.unreported || (!split && row.totalTokens > 0)) return null;
  return {
    currency: price.currency,
    cost: (row.inputTokens * price.input + row.outputTokens * price.output) / 1e6,
    partial: row.unreported > 0 || split < row.totalTokens,
  };
}
