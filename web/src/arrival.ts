import { useState } from 'react'
import type { AnimationEvent } from 'react'

/**
 * Props for a list whose rows come in one after another the first time it shows.
 *
 * Once the last row is in, the list stops marking itself, so rows added, removed or
 * filtered afterwards appear at once.
 */
export function useArrival() {
  const [arrived, setArrived] = useState(false)
  return {
    'data-arriving': arrived ? undefined : '',
    onAnimationEnd(event: AnimationEvent<HTMLElement>) {
      if (event.target === event.currentTarget.lastElementChild) setArrived(true)
    },
  }
}
