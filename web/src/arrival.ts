import { useState } from 'react'
import type { AnimationEvent } from 'react'

export function useArrival() {
  const [arrived, setArrived] = useState(false)
  return {
    'data-arriving': arrived ? undefined : '',
    onAnimationEnd(event: AnimationEvent<HTMLElement>) {
      if (event.target === event.currentTarget.lastElementChild) setArrived(true)
    },
  }
}
