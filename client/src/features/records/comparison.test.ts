import { expect, it } from 'vitest'
import { compareNoteText } from './comparison'
import { isOverdue } from './dates'

it('counts added and removed lines against an empty note', () => {
  const diff = compareNoteText('', 'First\nSecond')
  expect(diff.addedCount).toBe(2)
  expect(diff.removedCount).toBe(0)
})

it('keeps line order when comparing moved or edited lines', () => {
  const diff = compareNoteText('Heading\nA\nB\nEnd', 'Heading\nB\nA\nEnd')
  expect(diff.addedCount).toBe(1)
  expect(diff.removedCount).toBe(1)
  expect(diff.removed[0].changed).toBe(false)
  expect(diff.added[3].changed).toBe(false)
})

it('only marks an open task overdue after its due date', () => {
  expect(isOverdue({ due: '2026-03-02', status: 'open' }, '2026-03-03')).toBe(true)
  expect(isOverdue({ due: '2026-03-03', status: 'open' }, '2026-03-03')).toBe(false)
  expect(isOverdue({ due: '2026-03-02', status: 'done' }, '2026-03-03')).toBe(false)
})
