import { describe, it, expect } from 'vitest'
import type { Conversation } from '@/types'
import { applyInboxFilter, needsAdmin } from './inbox-filters'

const conv = (o: Partial<Conversation>) =>
  ({ id: 'c', status: 'open', unread_count: 0, ...o }) as Conversation

describe('needsAdmin', () => {
  it('flags a thread the AI handed off and nobody answered', () => {
    expect(needsAdmin(conv({ ai_autoreply_disabled: true, ai_handoff_summary: 'AI handed off' }))).toBe(true)
  })
  it('drops once a seller replied (note cleared) or the AI is still active', () => {
    expect(needsAdmin(conv({ ai_autoreply_disabled: true, ai_handoff_summary: null }))).toBe(false)
    expect(needsAdmin(conv({ ai_autoreply_disabled: false, ai_handoff_summary: 'x' }))).toBe(false)
  })
  it('ignores closed threads and powers the needs_admin filter', () => {
    const a = conv({ id: 'a', ai_autoreply_disabled: true, ai_handoff_summary: 'x' })
    const b = conv({ id: 'b', status: 'closed', ai_autoreply_disabled: true, ai_handoff_summary: 'x' })
    const c = conv({ id: 'c' })
    expect(applyInboxFilter([a, b, c], 'needs_admin', Date.now()).map((x) => x.id)).toEqual(['a'])
  })
})
