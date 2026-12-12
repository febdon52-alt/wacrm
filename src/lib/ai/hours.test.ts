import { describe, it, expect } from 'vitest'
import { isOpenNow, parseBusinessHours } from './hours'

describe('business hours', () => {
  const h = parseBusinessHours({
    AI_BUSINESS_HOURS: '08:00-21:00',
    AI_BUSINESS_DAYS: '1,2,3,4,5,6',
    AI_TIMEZONE: 'Asia/Jakarta',
  })
  it('is always open when unset or invalid', () => {
    expect(parseBusinessHours({})).toBeNull()
    expect(parseBusinessHours({ AI_BUSINESS_HOURS: 'x' })).toBeNull()
    expect(isOpenNow(null)).toBe(true)
  })
  it('is open inside hours (WIB = UTC+7)', () => {
    // Sat 2026-12-12 10:00 WIB
    expect(isOpenNow(h, new Date('2026-12-12T03:00:00Z'))).toBe(true)
  })
  it('is closed at night and on excluded days', () => {
    expect(isOpenNow(h, new Date('2026-12-12T16:00:00Z'))).toBe(false) // 23:00 WIB
    expect(isOpenNow(h, new Date('2026-12-13T03:00:00Z'))).toBe(false) // Sunday
  })
})
