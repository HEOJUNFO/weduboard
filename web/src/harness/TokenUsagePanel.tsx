import { Fragment, useEffect, useState } from 'react';
import { useLocal } from '../lib/useLocal';
import { Select } from '../ui/controls';
import { TokenPriceEditor } from './TokenPriceEditor';
import { estimate, format, formatTokens, money, units } from './tokenUsage';
import { SegGroup } from '../ui/Segmented';
import { getTokenUsage, type TokenUsageRow } from './api';

const periods = [[1, '今日'], [7, '近 7 天'], [30, '近 30 天'], [0, '全部']] as const;

export function TokenUsagePanel() {
  const [unit, setUnit] = useLocal('tokenUnit', '');
  const [editing, setEditing] = useState<TokenUsageRow | null>(null);
  const [priceDate, setPriceDate] = useState('');
  const [days, setDays] = useState(7);
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState<TokenUsageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setEditing(null);
    setLoading(true);
    setError('');
    getTokenUsage(days)
      .then((res) => { if (active) { setRows(res.rows); setPriceDate(res.priceDate); } })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [days, revision]);

  const sum = (key: 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'totalTokens' | 'calls' | 'unreported') =>
    rows.reduce((n, row) => n + (row[key] ?? 0), 0);
  const total = sum('totalTokens');
  const inputTotal = sum('inputTokens');
  const cachedTotal = sum('cachedInputTokens');
  const missing = sum('unreported');
  const calls = sum('calls');
  const noUsage = calls > 0 && missing === calls;
  const costs = rows.map(estimate);
  const totals = new Map<'USD' | 'CNY', number>();
  for (const cost of costs) {
    if (cost) totals.set(cost.currency, (totals.get(cost.currency) ?? 0) + cost.cost);
  }
  const incomplete = costs.filter((cost) => !cost || cost.partial).length;
  const noDetails = noUsage || (total > 0 && !inputTotal && !sum('outputTokens'));
  const cacheRate = !noDetails && inputTotal > 0 ? (cachedTotal / inputTotal) * 100 : null;
  const metrics = [
    { label: '总 Token', value: noUsage ? null : total },
    { label: '输入 Token', value: noDetails ? null : inputTotal },
    {
      label: '缓存命中',
      value: noDetails ? null : cachedTotal,
      sub: cacheRate !== null ? `命中率 ${cacheRate.toFixed(1)}%` : undefined,
      isCache: true,
    },
    { label: '输出 Token', value: noDetails ? null : sum('outputTokens') },
    { label: '调用次数', value: calls, isCount: true },
  ];

  return (
    <section className="harness-card token-usage">
      <div className="token-toolbar">
        <SegGroup role="radiogroup" aria-label="统计范围" className="seg-sm">
          {periods.map(([value, label]) => (
            <button key={value} role="radio" aria-checked={days === value} className={days === value ? 'is-on' : ''} onClick={() => setDays(value)}>
              {label}
            </button>
          ))}
        </SegGroup>
        <Select ariaLabel="Token 单位" prefix="单位" className="token-unit" size="sm" options={units} value={unit} onChange={setUnit} />
        <button className="btn-plain btn-sm" disabled={loading} onClick={() => setRevision((n) => n + 1)}>刷新</button>
      </div>
      {loading ? <div className="harness-empty" role="status">正在读取用量…</div> :
        error ? <div className="harness-empty" role="alert">{error}</div> : (
          <>
            <dl className="token-metrics">
              {metrics.map((m) => (
                <div key={m.label} className={m.isCache && cachedTotal > 0 ? 'is-cache' : undefined}>
                  <dt>{m.label}</dt>
                  <dd title={m.value === null ? undefined : format(m.value)}>
                    {m.value === null ? '—' : m.isCount ? format(m.value) : formatTokens(m.value, unit)}
                  </dd>
                  {m.sub && <small className="token-metric-sub">{m.sub}</small>}
                </div>
              ))}
            </dl>
            {rows.length > 0 && (
              <div className="token-cost-summary">
                <span>预估费用</span>
                {totals.size ? Array.from(totals, ([currency, cost]) => <strong key={currency}>{money(cost, currency)}</strong>) : <strong>—</strong>}
                {incomplete > 0 && <span>{incomplete} 项缺少单价或用量明细，未全部计入</span>}
              </div>
            )}
            {rows.length === 0 ? (
              <div className="harness-empty">这段时间暂无调用记录。使用模型后可在这里查看用量。</div>
            ) : (
              <div className="token-table">
                <table aria-label="各模型 Token 用量">
                  <thead><tr><th>模型 / 服务商</th><th>调用次数</th><th>输入</th><th>缓存命中</th><th>输出</th><th>总 Token</th><th>用量占比</th><th>预估费用</th></tr></thead>
                  <tbody>
                    {rows.map((row, index) => {
                      const cost = costs[index];
                      const share = total ? row.totalTokens / total * 100 : 0;
                      const unknown = row.unreported === row.calls;
                      const noSplit = unknown || (row.totalTokens > 0 && !row.inputTokens && !row.outputTokens);
                      const cached = row.cachedInputTokens ?? 0;
                      const hitPct = row.inputTokens > 0 ? (cached / row.inputTokens) * 100 : 0;
                      return (
                        <Fragment key={JSON.stringify([row.providerId, row.model])}>
                          <tr>
                            <td title={`最近调用 ${row.lastDay}`}>{row.model}<small>{row.providerName}</small></td>
                            <td>{format(row.calls)}{row.unreported > 0 && <small>{format(row.unreported)} 次未上报</small>}</td>
                            <td title={noSplit ? undefined : format(row.inputTokens)}>{noSplit ? '—' : formatTokens(row.inputTokens, unit)}</td>
                            <td title={noSplit ? undefined : cached > 0 ? `缓存命中 ${format(cached)} / 输入 ${format(row.inputTokens)}` : '未命中缓存或上游未返回缓存明细'}>
                              {noSplit ? '—' : cached > 0 ? (
                                <>
                                  <span className="token-cache-val">{formatTokens(cached, unit)}</span>
                                  <small>命中 {hitPct.toFixed(1)}%</small>
                                </>
                              ) : (
                                '0'
                              )}
                            </td>
                            <td title={noSplit ? undefined : format(row.outputTokens)}>{noSplit ? '—' : formatTokens(row.outputTokens, unit)}</td>
                            <td title={unknown ? undefined : format(row.totalTokens)}><strong>{unknown ? '—' : formatTokens(row.totalTokens, unit)}</strong></td>
                            <td>{unknown || !total ? '—' : (
                              <div className="token-share">
                                <span><i style={{ width: share + '%' }} /></span>{share.toFixed(1)}%
                              </div>
                            )}</td>
                            <td>
                              <strong>{cost ? money(cost.cost, cost.currency) : '—'}</strong>
                              {cost?.partial && <small>部分用量</small>}
                              <button className="link-btn token-price-btn" aria-expanded={editing === row}
                                onClick={() => setEditing(editing === row ? null : row)}>
                                {row.customPrice ? '自定义单价' : row.reference ? '参考单价' : '设置单价'}
                              </button>
                            </td>
                          </tr>
                          {editing === row && (
                            <tr><td colSpan={8}>
                              <TokenPriceEditor row={row} onClose={() => setEditing(null)} onSaved={() => setRevision((n) => n + 1)} />
                            </td></tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="token-note">
              按本机日期统计，含连通性测试和重试。缓存命中取自上游返回的缓存输入 Token（如 OpenAI / DeepSeek / 豆包等自动前缀缓存）；预估费用仍按标准输入输出单价计算，未计缓存折扣、阶梯价和按张收费。
              {rows.some((row) => row.reference) && <> 参考价来自 Models.dev（{priceDate}）。</>}
              {rows.some((row) => row.subscription) && <strong>OpenCode Go 显示按量等值费用，实际扣款以订阅账单为准。</strong>}
              {missing > 0 && <strong>有 {format(missing)} 次调用未返回 Token 用量，仅计入调用次数。</strong>}
            </p>
          </>
        )}
    </section>
  );
}
