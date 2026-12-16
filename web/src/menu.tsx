import { CaretDown } from '@phosphor-icons/react'
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'

type Option = { value: string; label: string }

/**
 * One choice out of a list whose length is not known ahead: a button that says what is
 * chosen, and opens the list under itself. A few fixed choices are segmented buttons
 * instead (docs/design.md).
 */
export function Menu(props: {
  label: string
  value: string
  options: Option[]
  onChange: (value: string) => void
}) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLUListElement>(null)
  // The option the keys are on while the list is open; `null` while it is closed.
  const [active, setActive] = useState<number | null>(null)
  // A value that is not in the list yet, or no longer, reads as the first option.
  const chosen = Math.max(
    props.options.findIndex((option) => option.value === props.value),
    0,
  )

  useEffect(() => {
    if (active === null) return
    list.current?.focus()
    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const open = () => setActive(chosen)
  function close() {
    setActive(null)
    button.current?.focus()
  }
  function choose(index: number) {
    props.onChange(props.options[index].value)
    close()
  }

  function onButtonKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    open()
  }
  function onListKey(event: KeyboardEvent) {
    if (active === null) return
    const last = props.options.length - 1
    if (event.key === 'ArrowDown') setActive(Math.min(active + 1, last))
    else if (event.key === 'ArrowUp') setActive(Math.max(active - 1, 0))
    else if (event.key === 'Enter') choose(active)
    else if (event.key === 'Escape') close()
    else return
    event.preventDefault()
  }

  return (
    <div
      className="menu"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setActive(null)
      }}
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={active !== null}
        aria-label={`${props.label}：${props.options[chosen].label}`}
        // Where a pressed button takes no focus, the press would blur the open list and close
        // it, and the click would open it again.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => (active === null ? open() : close())}
        onKeyDown={onButtonKey}
      >
        {props.options[chosen].label}
        <CaretDown weight="fill" aria-hidden />
      </button>
      {active !== null && (
        <ul
          ref={list}
          role="listbox"
          aria-label={props.label}
          aria-activedescendant={`${id}-${active}`}
          tabIndex={-1}
          onKeyDown={onListKey}
        >
          {props.options.map((option, index) => (
            <li
              key={option.value}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === chosen}
              className={index === active ? 'active' : undefined}
              onClick={() => choose(index)}
            >
              {option.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
