import { useEffect, useEffectEvent, useRef } from 'react'

// The second history entry a page keeps for itself while it has changes.
const marked = () => Boolean(window.history.state?.leavingSecond)
const keyHere = (): string | null => window.history.state?.key ?? null
const mark = () => window.history.pushState({ ...window.history.state, leavingSecond: true }, '')

/** Leaving the page with changes that are not saved asks `question` first. */
export function useLeaving(dirty: boolean, question: string) {
  const leaving = useRef(false)
  useEffect(() => {
    if (!dirty) return
    const onUnload = (event: BeforeUnloadEvent) => {
      // Already answered, when the back button is what is leaving.
      if (!leaving.current) event.preventDefault()
    }
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]')
      if (!link || link.target === '_blank') return
      if (!window.confirm(question)) event.preventDefault()
    }
    window.addEventListener('beforeunload', onUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty, question])

  // The back button cannot be refused, so the first change puts a second entry for this
  // page in the history, marked as such. One step back from it lands on this page still,
  // where it can be asked about: staying puts the entry back, leaving goes back once more.
  // `second` is the router's key for the entry the page was on before the last move in the
  // history, when that entry was the marked one.
  const second = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    // A page reloaded, or come back to, on its second entry has it already.
    if (!marked() && dirty) mark()
    if (marked()) second.current = keyHere()
  }, [dirty])
  const onMoved = useEffectEvent(() => {
    const from = second.current
    second.current = marked() ? keyHere() : undefined
    // Only the step from the second entry to the first is the page's to answer: anything
    // else went where the teacher sent it, and the router has shown it already.
    if (from === undefined || marked() || keyHere() !== from) return
    if (dirty && !window.confirm(question)) {
      mark()
      second.current = keyHere()
      return
    }
    leaving.current = true
    window.history.back()
  })
  useEffect(() => {
    const onPop = () => onMoved()
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
}
