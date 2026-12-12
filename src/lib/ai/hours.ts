/**
 * Business-hours check for the AI auto-reply, configured by env so no
 * migration is needed:
 *   AI_BUSINESS_HOURS="08:00-21:00"   (empty / unset → always open)
 *   AI_BUSINESS_DAYS="1,2,3,4,5,6"    (1=Mon … 7=Sun; unset → every day)
 *   AI_TIMEZONE="Asia/Jakarta"        (default)
 *
 * The AI keeps answering outside these hours; the hours only decide which
 * holding message a handed-off customer sees and what the model is told
 * about the team's availability.
 */
export interface BusinessHours {
  startMin: number
  endMin: number
  days: number[]
  timeZone: string
  startLabel: string
}

export function parseBusinessHours(
  env: Record<string, string | undefined> = process.env,
): BusinessHours | null {
  const raw = env.AI_BUSINESS_HOURS?.trim()
  const m = raw?.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/)
  if (!m) return null
  const startMin = Number(m[1]) * 60 + Number(m[2])
  const endMin = Number(m[3]) * 60 + Number(m[4])
  if (startMin >= 1440 || endMin > 1440 || startMin === endMin) return null
  const days = (env.AI_BUSINESS_DAYS ?? '1,2,3,4,5,6,7')
    .split(',')
    .map((d) => Number(d.trim()))
    .filter((d) => d >= 1 && d <= 7)
  return {
    startMin,
    endMin,
    days: days.length ? days : [1, 2, 3, 4, 5, 6, 7],
    timeZone: env.AI_TIMEZONE?.trim() || 'Asia/Jakarta',
    startLabel: `${m[1].padStart(2, '0')}:${m[2]}`,
  }
}

const WEEKDAY: Record<string, number> = {
  Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7,
}

/** True when `now` falls inside the configured hours (or none configured). */
export function isOpenNow(
  hours: BusinessHours | null,
  now: Date = new Date(),
): boolean {
  if (!hours) return true
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: hours.timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now)
  } catch {
    return true
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const day = WEEKDAY[get('weekday')] ?? 1
  const minutes = Number(get('hour')) * 60 + Number(get('minute'))
  if (!hours.days.includes(day)) return false
  return hours.startMin < hours.endMin
    ? minutes >= hours.startMin && minutes < hours.endMin
    : minutes >= hours.startMin || minutes < hours.endMin
}
