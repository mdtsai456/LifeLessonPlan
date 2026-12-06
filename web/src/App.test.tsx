import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import App from './App.tsx'

test('shows the app title on the home page', () => {
  render(<App />)
  expect(screen.getByRole('heading', { name: '生活教案' })).toBeInTheDocument()
})
