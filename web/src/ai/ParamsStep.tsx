import { SubjectField } from '../subjects/SubjectField';
import { DIFFICULTIES, EXTRA_MAX, type GenParams } from './types';
import { TypePicker } from './TypePicker';
import { checkExtra, EXTRA_PLACEHOLDER } from './extra';
import { GradeField } from './GradeField';
import { SegGroup } from '../ui/Segmented';

export { GRADES } from './GradeField';

export const DEFAULT_PARAMS: GenParams = { grade: '八年级', subject: '数学', type: '单选', difficulty: '中等', count: 3, goal: '' };

/** 额外要求输入：字数、冲突与个人信息提示。 */
export function ExtraField({ value, onChange, params, note, disabled }: { value: string; onChange: (v: string) => void; params: Pick<GenParams, 'type' | 'types' | 'count' | 'difficulty'>; note?: string; disabled?: boolean }) {
  const chk = checkExtra(value, params);
  return (
    <label className="field-label">
      <span>
        额外要求（可选，{value.length}/{EXTRA_MAX}）
      </span>
      <textarea className="field" rows={3} maxLength={EXTRA_MAX} disabled={disabled} placeholder={EXTRA_PLACEHOLDER} value={value} onChange={(e) => onChange(e.target.value)} />
      <small className="muted">{note ?? '只作为出题偏好：题型、数量、难度以上方选择为准；不会改变审核流程。只对本次生成有效，并随题卡保存（单题重生成沿用）。'}</small>
      {chk.errors.map((m) => (
        <span key={m} className="notice error small">{m}</span>
      ))}
      {chk.conflicts.map((m) => (
        <span key={m} className="notice warn small">与参数冲突：{m}</span>
      ))}
      {chk.notes.map((m) => (
        <span key={m} className="notice small">{m}</span>
      ))}
    </label>
  );
}

export function ParamsStep({
  params,
  onParams,
  disabled,
  extra,
  onExtra,
}: {
  params: GenParams;
  onParams: (p: GenParams) => void;
  disabled?: boolean;
  extra?: string;
  onExtra?: (v: string) => void;
}) {
  const set = (patch: Partial<GenParams>) => onParams({ ...params, ...patch });
  return (
    <section className="panel-sec">
      <h3>出题参数</h3>
      <fieldset className="params" disabled={disabled}>
        <div className="field-label">
          <span>学科</span>
          <SubjectField params={params} onParams={onParams} disabled={disabled} />
        </div>
        <div className="field-label">
          <span>学段</span>
          <GradeField value={params.grade} onChange={(v) => set({ grade: v })} disabled={disabled} />
        </div>
        <div className="field-label">
          <span>题型与数量（先选题型，再调题数）</span>
          <TypePicker params={params} onParams={onParams} disabled={disabled} maxCount={5} />
        </div>
        <div className="field-label">
          <span>难度</span>
          <SegGroup as="div">
            {DIFFICULTIES.map((d) => (
              <button key={d} className={params.difficulty === d ? 'is-on' : ''} onClick={() => set({ difficulty: d })}>
                {d}
              </button>
            ))}
          </SegGroup>
        </div>
        <label className="field-label">
          <span>教学目标（可选）</span>
          <input className="field" maxLength={200} placeholder="例如：会由图象求一次函数解析式" value={params.goal} onChange={(e) => set({ goal: e.target.value })} />
        </label>
        {onExtra && <ExtraField value={extra ?? ''} onChange={onExtra} params={params} disabled={disabled} />}
      </fieldset>
    </section>
  );
}
