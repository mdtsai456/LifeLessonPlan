import { useRef } from 'react'

export type Slot = number | null
export type Question = { key: number; correct: Slot; distractors: Slot[] }

const MIN_QUESTIONS = 3
const MAX_QUESTIONS = 9
const SLOT_NAMES = ['正確物件', '干擾物件 1', '干擾物件 2']

let nextKey = 0
export const newQuestion = (
  correct: Slot = null,
  distractors: Slot[] = [null, null],
): Question => ({ key: nextKey++, correct, distractors })

export const materialsOf = (question: Question) => [question.correct, ...question.distractors]

export const withMaterial = (question: Question, slot: number, id: number): Question =>
  slot === 0
    ? { ...question, correct: id }
    : {
        ...question,
        distractors: question.distractors.map((old, at) => (at === slot - 1 ? id : old)),
      }

export function ParkourFields(props: {
  theme: string
  speed: string
  questions: Question[]
  onTheme: (theme: string) => void
  onSpeed: (speed: string) => void
  onQuestions: (questions: Question[]) => void
  onOpen: (question: number, slot: number) => void
}) {
  const { questions, onQuestions } = props
  const dragged = useRef<number | null>(null)
  const move = (from: number, to: number) => {
    const next = [...questions]
    next.splice(to, 0, ...next.splice(from, 1))
    onQuestions(next)
  }
  return (
    <>
      <label>
        主題（訓練期間會一直顯示）
        <input
          value={props.theme}
          maxLength={50}
          onChange={(event) => props.onTheme(event.target.value)}
          required
        />
      </label>
      <label>
        前進速度
        <input
          type="number"
          min="0.1"
          step="0.1"
          value={props.speed}
          onChange={(event) => props.onSpeed(event.target.value)}
          required
        />
      </label>
      <fieldset>
        <legend>
          題目（{questions.length} 題，{MIN_QUESTIONS} 到 {MAX_QUESTIONS} 題）
        </legend>
        <p>
          <small>
            依這裡的順序出題，可以拖曳或用上移、下移調整。三個物件會由遊戲隨機排在左、中、右跑道。
          </small>
        </p>
        <ol className="plain questions">
          {questions.map((question, index) => (
            <li
              key={question.key}
              className="row wrap"
              draggable
              onDragStart={() => (dragged.current = index)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault()
                if (dragged.current !== null && dragged.current !== index)
                  move(dragged.current, index)
                dragged.current = null
              }}
            >
              <strong>第 {index + 1} 題</strong>
              {materialsOf(question).map((id, slot) => (
                <button
                  key={slot}
                  type="button"
                  className={slot === 0 ? 'slot correct' : 'slot'}
                  aria-label={`第 ${index + 1} 題${SLOT_NAMES[slot]}：${id === null ? '尚未選擇' : `素材 ${id}`}`}
                  onClick={() => props.onOpen(index, slot)}
                >
                  {id === null ? (
                    SLOT_NAMES[slot]
                  ) : (
                    <img src={`/api/materials/${id}/thumbnail`} alt="" />
                  )}
                </button>
              ))}
              <span className="row">
                <button
                  type="button"
                  aria-label={`第 ${index + 1} 題上移`}
                  disabled={index === 0}
                  onClick={() => move(index, index - 1)}
                >
                  上移
                </button>
                <button
                  type="button"
                  aria-label={`第 ${index + 1} 題下移`}
                  disabled={index === questions.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  下移
                </button>
                <button
                  className="danger"
                  type="button"
                  aria-label={`刪除第 ${index + 1} 題`}
                  disabled={questions.length <= MIN_QUESTIONS}
                  onClick={() => onQuestions(questions.filter((_, at) => at !== index))}
                >
                  刪除
                </button>
              </span>
            </li>
          ))}
        </ol>
        <button
          type="button"
          disabled={questions.length >= MAX_QUESTIONS}
          onClick={() => onQuestions([...questions, newQuestion()])}
        >
          新增一題
        </button>
      </fieldset>
    </>
  )
}
