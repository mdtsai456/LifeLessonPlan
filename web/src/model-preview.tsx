import { createElement, useEffect, useEffectEvent, useState } from 'react'

export function ModelPreview({
  src,
  alt,
  onError,
}: {
  src: string
  alt: string
  /** Told when the model will not load. */
  onError?: () => void
}) {
  const [viewer, setViewer] = useState<HTMLElement | null>(null)
  const failed = useEffectEvent(() => onError?.())
  useEffect(() => void import('@google/model-viewer'), [])
  // React does not pass this element's own events on as props, so it is listened to directly.
  useEffect(() => {
    const listener = () => failed()
    viewer?.addEventListener('error', listener)
    return () => viewer?.removeEventListener('error', listener)
  }, [viewer])
  // The element loads its model only once it is in view, which is all the waiting a list needs.
  // Built without JSX because `model-viewer` is a custom element React has no types for.
  return createElement('model-viewer', {
    ref: setViewer,
    class: 'preview',
    src,
    alt,
    'camera-controls': true,
    'touch-action': 'pan-y',
  })
}
