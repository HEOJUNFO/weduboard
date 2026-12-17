import { useState } from 'react';
import { Select } from '../ui/controls';
import { saveTokenPrice, type TokenPrice, type TokenUsageRow } from './api';

export function TokenPriceEditor({ row, onClose, onSaved }: {
  row: TokenUsageRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const price = row.customPrice ?? row.reference;
  const [currency, setCurrency] = useState<TokenPrice['currency']>(price?.currency ?? 'CNY');
  const [input, setInput] = useState(String(price?.input ?? ''));
  const [output, setOutput] = useState(String(price?.output ?? ''));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(value: TokenPrice | null) {
    setSaving(true);
    try {
      await saveTokenPrice(row, value);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  }

  return (
    <form className="token-price-form" onSubmit={(event) => {
      event.preventDefault();
      if (!saving) void save({ currency, input: Number(input), output: Number(output) });
    }}>
      <strong>{row.model} · 每百万 Token 单价</strong>
      <div className="token-price-fields">
        <Select<TokenPrice['currency']> ariaLabel="单价币种" value={currency} size="sm" onChange={setCurrency}
          options={[{ value: 'CNY', label: '人民币 ¥' }, { value: 'USD', label: '美元 $' }]} />
        <label>输入<input className="ui-input" type="number" min="0" max="1000000" step="any" required value={input} onChange={(e) => setInput(e.target.value)} /></label>
        <label>输出<input className="ui-input" type="number" min="0" max="1000000" step="any" required value={output} onChange={(e) => setOutput(e.target.value)} /></label>
        <button type="submit" disabled={saving} className="btn-primary btn-sm">保存单价</button>
        <button type="button" disabled={saving} className="btn-plain btn-sm" onClick={onClose}>取消</button>
        {row.customPrice && <button type="button" disabled={saving} className="link-btn" onClick={() => void save(null)}>{row.reference ? '恢复参考价' : '清除单价'}</button>}
      </div>
      <small>保存后会按新单价重新估算该服务下此模型的全部历史用量。切换币种不会自动换算。</small>
      {error && <div role="alert">{error}</div>}
    </form>
  );
}
