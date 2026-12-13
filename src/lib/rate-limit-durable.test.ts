import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({ rpc: h.rpc }),
}))

import { __resetRateLimitForTests, checkRateLimitDurable } from './rate-limit'

const OPTS = { limit: 3, windowMs: 60_000 }

describe('checkRateLimitDurable', () => {
  beforeEach(() => {
    __resetRateLimitForTests()
    h.rpc.mockReset()
  })

  it('follows the shared counter when the database answers', async () => {
    h.rpc.mockResolvedValue({
      data: [{ allowed: false, remaining: 0, reset_at: new Date(Date.now() + 5000).toISOString() }],
      error: null,
    })
    const res = await checkRateLimitDurable('k1', OPTS)
    expect(res.success).toBe(false)
    expect(h.rpc).toHaveBeenCalledWith('rate_limit_hit', {
      p_key: 'k1',
      p_limit: 3,
      p_window_ms: 60_000,
    })
  })

  it('allows when the shared counter is under budget', async () => {
    h.rpc.mockResolvedValue({
      data: [{ allowed: true, remaining: 2, reset_at: new Date(Date.now() + 5000).toISOString() }],
      error: null,
    })
    expect((await checkRateLimitDurable('k2', OPTS)).success).toBe(true)
  })

  it('falls back to the in-memory verdict when the database errors', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    expect((await checkRateLimitDurable('k3', OPTS)).success).toBe(true)
  })

  it('falls back when the call throws', async () => {
    h.rpc.mockRejectedValue(new Error('network'))
    expect((await checkRateLimitDurable('k4', OPTS)).success).toBe(true)
  })

  it('blocks locally without touching the database once the local bucket is full', async () => {
    h.rpc.mockResolvedValue({ data: [{ allowed: true, remaining: 1, reset_at: null }], error: null })
    for (let i = 0; i < 3; i++) await checkRateLimitDurable('k5', OPTS)
    h.rpc.mockClear()
    expect((await checkRateLimitDurable('k5', OPTS)).success).toBe(false)
    expect(h.rpc).not.toHaveBeenCalled()
  })
})
