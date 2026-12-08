import { createElement, useEffect } from 'react'

export function ModelPreview({ src, alt }: { src: string; alt: string }) {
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
