// 手动更新参考价：npx tsx scripts/update-token-prices.mts。工作台运行时不联网查询价格。
import { writeFile } from 'node:fs/promises';
import { PROVIDER_PRESETS } from '../server/src/harness/modelRouter.ts';

const res = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(30000) });
if (!res.ok) throw new Error(`models.dev HTTP ${res.status}`);
const catalog = await res.json();
const aliases: Record<string, string> = {
  'openai-compat': 'openai', dashscope: 'alibaba-cn', 'dashscope-intl': 'alibaba', siliconflow: 'siliconflow-cn',
  fireworks: 'fireworks-ai', together: 'togetherai', 'vercel-ai-gateway': 'vercel',
};
const lines = [
  '// https://models.dev/api.json · 由 scripts/update-token-prices.mts 生成，单位为美元 / 百万 Token [输入, 输出]。',
  `export const priceDate = '${new Date().toISOString().slice(0, 10)}';`,
  'export const tokenPrices: Record<string, Record<string, [number, number]>> = {',
];
for (const preset of PROVIDER_PRESETS) {
  if (preset.category === 'image' || preset.allowEmptyKey) continue;
  const models = catalog[aliases[preset.id] ?? preset.id]?.models;
  if (!models) continue;
  const ids = ['opencode-go', 'deepseek'].includes(preset.id) ? Object.keys(models).sort() : preset.suggestedModels;
  const rates = ids.flatMap((id) => {
    const cost = models[id]?.cost;
    if (!Number.isFinite(cost?.input) || !Number.isFinite(cost?.output) || cost.input < 0 || cost.output < 0) return [];
    return [`    ${JSON.stringify(id)}: [${cost.input}, ${cost.output}],`];
  });
  if (rates.length) lines.push(`  '${preset.id}': {`, ...rates, '  },');
}
lines.push('};', '');
await writeFile(new URL('../server/src/harness/tokenPrices.ts', import.meta.url), lines.join('\n'));
