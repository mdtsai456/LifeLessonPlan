import { createElement, useEffect } from 'react'

/** A 3D model the teacher can turn and zoom with a mouse or a finger. */
export function ModelPreview({ src, alt }: { src: string; alt: string }) {
  // The viewer is large, so it is fetched only when a preview is first opened.
  useEffect(() => void import('@google/model-viewer'), [])
  // Built without JSX because `model-viewer` is a custom element React has no types for.
  return createElement('model-viewer', {
    class: 'preview',
    src,
    alt,
    'camera-controls': true,
    'touch-action': 'pan-y',
  })
}
