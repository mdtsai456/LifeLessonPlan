import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Vitest runs without global test functions, so Testing Library cannot register this itself.
afterEach(cleanup)

// React Flow measures its canvas and nodes; jsdom has no layout, so give it fixed sizes.
class FakeResizeObserver {
  callback: ResizeObserverCallback
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
  }
  observe(target: Element) {
    this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)
  }
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
globalThis.DOMMatrixReadOnly = class {
  m22: number
  constructor(transform?: string) {
    this.m22 = Number(transform?.match(/scale\(([\d.]+)\)/)?.[1] ?? 1)
  }
} as unknown as typeof DOMMatrixReadOnly
Object.defineProperties(HTMLElement.prototype, {
  offsetHeight: { get: () => 50 },
  offsetWidth: { get: () => 150 },
})
