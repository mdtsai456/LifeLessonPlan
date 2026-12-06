const MIN = 3
const MAX = 9

function Models(props: {
  title: string
  label: string
  ids: number[]
  onChange: (ids: number[]) => void
  onAdd: () => void
}) {
  const { ids } = props
  return (
    <fieldset>
      <legend>
        {props.title}（{ids.length} 個，{MIN} 到 {MAX} 個）
      </legend>
      <div className="row wrap">
        {ids.map((id) => (
          <button
            key={id}
            type="button"
            className="slot"
            aria-label={`移除${props.label}素材 ${id}`}
            title="按一下移除"
            onClick={() => props.onChange(ids.filter((old) => old !== id))}
          >
            <img src={`/api/materials/${id}/thumbnail`} alt="" />
          </button>
        ))}
        <button
          type="button"
          className="slot"
          aria-label={`加入${props.label}模型`}
          disabled={ids.length >= MAX}
          onClick={props.onAdd}
        >
          加入模型
        </button>
      </div>
    </fieldset>
  )
}

/** Why the settings cannot be saved yet, or nothing when they can. */
export function vacuumProblem(pairs: number[], distractors: number[]) {
  if (pairs.length < MIN) return `配對至少要 ${MIN} 組`
  if (distractors.length < MIN) return `干擾物至少要 ${MIN} 個`
  return ''
}

export function VacuumFields(props: {
  pairs: number[]
  distractors: number[]
  onPairs: (ids: number[]) => void
  onDistractors: (ids: number[]) => void
  onAdd: (group: 'pairs' | 'distractors') => void
}) {
  const { pairs, distractors } = props
  return (
    <>
      <Models
        title="正確配對（每個模型會出現兩個）"
        label="配對"
        ids={pairs}
        onChange={props.onPairs}
        onAdd={() => props.onAdd('pairs')}
      />
      <Models
        title="干擾物（每個模型出現一個）"
        label="干擾"
        ids={distractors}
        onChange={props.onDistractors}
        onAdd={() => props.onAdd('distractors')}
      />
      <p>
        <small>
          遊戲中會有 {pairs.length * 2 + distractors.length} 個物件。配對與干擾的模型都不能重複。
        </small>
      </p>
    </>
  )
}
