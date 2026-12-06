/** One goal: its name and the models that belong in it. */
export type Category = { key: number; name: string; materials: number[] }

export const MIN_GOALS = 3
export const MAX_GOALS = 5
const MODELS_PER_GOAL = 3

let nextKey = 0
export const newCategory = (name = '', materials: number[] = []): Category => ({
  key: nextKey++,
  name,
  materials,
})

export function ArenaFields(props: {
  categories: Category[]
  onChange: (categories: Category[]) => void
  onAdd: (category: number) => void
}) {
  const { categories, onChange } = props
  const most = categories.length * MODELS_PER_GOAL
  const total = categories.reduce((sum, category) => sum + category.materials.length, 0)
  const change = (index: number, changed: Partial<Category>) =>
    onChange(categories.map((old, at) => (at === index ? { ...old, ...changed } : old)))
  return (
    <fieldset>
      <legend>
        球門與分類（{categories.length} 個球門，模型 {total} / {most} 個）
      </legend>
      <p>
        <small>
          每個球門一個分類，{MIN_GOALS} 到 {MAX_GOALS} 個。每個分類至少一個模型；模型不能重複，
          總數不能超過球門數量的 {MODELS_PER_GOAL} 倍。遊戲會隨機決定模型出現的順序。
        </small>
      </p>
      <ol className="plain questions">
        {categories.map((category, index) => (
          <li key={category.key} className="row wrap">
            <input
              aria-label={`第 ${index + 1} 個分類的名稱`}
              placeholder={`第 ${index + 1} 個分類的名稱`}
              value={category.name}
              maxLength={50}
              onChange={(event) => change(index, { name: event.target.value })}
              required
            />
            <button
              className="danger"
              type="button"
              aria-label={`刪除第 ${index + 1} 個分類`}
              disabled={categories.length <= MIN_GOALS}
              onClick={() => onChange(categories.filter((_, at) => at !== index))}
            >
              刪除分類
            </button>
            <div className="row wrap models">
              {category.materials.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="slot"
                  aria-label={`從第 ${index + 1} 個分類移除素材 ${id}`}
                  title="按一下移除"
                  onClick={() =>
                    change(index, { materials: category.materials.filter((old) => old !== id) })
                  }
                >
                  <img src={`/api/materials/${id}/thumbnail`} alt="" />
                </button>
              ))}
              <button
                type="button"
                className="slot"
                aria-label={`在第 ${index + 1} 個分類加入模型`}
                disabled={total >= most}
                onClick={() => props.onAdd(index)}
              >
                加入模型
              </button>
            </div>
          </li>
        ))}
      </ol>
      <button
        type="button"
        disabled={categories.length >= MAX_GOALS}
        onClick={() => onChange([...categories, newCategory()])}
      >
        新增球門
      </button>
    </fieldset>
  )
}
