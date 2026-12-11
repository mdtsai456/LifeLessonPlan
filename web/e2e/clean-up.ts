import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

const WRITE = { 'X-CSRF-Protection': '1' }

/**
 * Deletes the students and materials whose names start with `name`, as the teacher the page
 * is logged in as. Students go first: their configurations are what keeps a material in use.
 * Without this, a reused database reaches the cap on students after a few runs.
 */
export async function deleteNamed(page: Page, name: string) {
  const students = await (await page.request.get('/api/students')).json()
  for (const student of students.items)
    if (student.display_name.startsWith(name)) {
      const deleted = await page.request.delete(`/api/students/${student.id}`, { headers: WRITE })
      expect(deleted.status()).toBe(204)
    }

  const query = new URLSearchParams({ q: name, mine: 'true' })
  const materials = await (await page.request.get(`/api/materials?${query}`)).json()
  for (const material of materials.items)
    if (material.name.startsWith(name)) {
      const deleted = await page.request.delete(`/api/materials/${material.id}`, {
        headers: WRITE,
      })
      expect(deleted.status()).toBe(204)
    }
}
