// 出题参数里的学科（分段：数学 / 物理 / 化学）与物理的 g 取值。默认来自板书学科；切换学科时题型收窄到该学科可用的题型。
import type { GenParams } from '../ai/types';
import { G_CHOICES, SUBJECT_IDS, SUBJECTS, paramsForSubject, subjectOf } from './subjects';
import { SegGroup } from '../ui/Segmented';

export function SubjectField<P extends GenParams>({ params, onParams, disabled, compact }: { params: P; onParams: (p: P) => void; disabled?: boolean; compact?: boolean }) {
  const cur = subjectOf(params.subject);
  return (
    <span className={`subject-field ${compact ? 'is-compact' : ''}`}>
      <SegGroup role="radiogroup" aria-label="学科">
        {SUBJECT_IDS.map((id) => (
          <button key={id} type="button" role="radio" aria-checked={cur === id} className={cur === id ? 'is-on' : ''} disabled={disabled} onClick={() => cur !== id && onParams(paramsForSubject(params, id))}>
            {SUBJECTS[id].label}
          </button>
        ))}
      </SegGroup>
      {SUBJECTS[cur].hasG && (
        <SegGroup role="radiogroup" aria-label="重力加速度 g" title="重力加速度取值：题干写明，计算按此取值">
          {G_CHOICES.map((g) => (
            <button key={g} type="button" role="radio" aria-checked={(params.g ?? 10) === g} className={(params.g ?? 10) === g ? 'is-on' : ''} disabled={disabled} onClick={() => onParams({ ...params, g })}>
              g = {g}
            </button>
          ))}
        </SegGroup>
      )}
    </span>
  );
}
