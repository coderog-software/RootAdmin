/**
 * A small five-field cron parser (minute hour day-of-month month day-of-week),
 * evaluated in UTC. Supports *, lists, ranges, steps and the @hourly, @daily,
 * @weekly, @monthly and @yearly shortcuts. Like classic cron, when both
 * day-of-month and day-of-week are restricted, either may match.
 */

const ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
}

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
]

export type Cron = {
  minute: Set<number>
  hour: Set<number>
  day: Set<number>
  month: Set<number>
  weekday: Set<number>
  dayRestricted: boolean
  weekdayRestricted: boolean
}

function field(text: string, [min, max]: [number, number]): Set<number> {
  const out = new Set<number>()
  for (const part of text.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!m) throw new Error(`"${part}" is not a valid cron field`)
    let from = min
    let to = max
    if (m[2] !== undefined) {
      from = Number(m[2])
      to = m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? max : from
    }
    const step = m[4] !== undefined ? Number(m[4]) : 1
    if (from < min || to > max || from > to || step < 1) {
      throw new Error(`"${part}" is out of range (${min}-${max})`)
    }
    for (let v = from; v <= to; v += step) out.add(v)
  }
  return out
}

export function parseCron(expression: string): Cron {
  const expr = ALIASES[expression.trim().toLowerCase()] ?? expression.trim()
  const parts = expr.split(/\s+/)
  if (parts.length !== 5) throw new Error('A cron schedule has five fields: m h dom mon dow')
  const [minute, hour, day, month, weekday] = parts.map((p, i) => field(p, RANGES[i]))
  if (weekday.has(7)) weekday.add(0) // 7 and 0 are both Sunday
  return {
    minute,
    hour,
    day,
    month,
    weekday,
    dayRestricted: parts[2] !== '*',
    weekdayRestricted: parts[4] !== '*',
  }
}

export function validCron(expression: string) {
  try {
    parseCron(expression)
    return true
  } catch {
    return false
  }
}

export function cronMatches(cron: Cron, at: Date) {
  if (!cron.minute.has(at.getUTCMinutes()) || !cron.hour.has(at.getUTCHours())) return false
  if (!cron.month.has(at.getUTCMonth() + 1)) return false
  const dom = cron.day.has(at.getUTCDate())
  const dow = cron.weekday.has(at.getUTCDay())
  if (cron.dayRestricted && cron.weekdayRestricted) return dom || dow
  return dom && dow
}

/** The next time the schedule fires after `from` (minute precision), within 62 days. */
export function nextRun(expression: string, from = new Date()): Date | null {
  const cron = parseCron(expression)
  const t = new Date(from)
  t.setUTCSeconds(0, 0)
  for (let i = 0; i < 62 * 24 * 60; i++) {
    t.setUTCMinutes(t.getUTCMinutes() + 1)
    if (cronMatches(cron, t)) return new Date(t)
  }
  return null
}

/**
 * Split a command line into argv. Handles single and double quotes and
 * backslash escapes; there is no shell, so no globbing, pipes or variables.
 */
export function splitCommand(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i]
      else cur += c
    } else if (c === '"' || c === "'") {
      quote = c
      started = true
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i]
      started = true
    } else if (/\s/.test(c)) {
      if (started) out.push(cur)
      cur = ''
      started = false
    } else {
      cur += c
      started = true
    }
  }
  if (quote) throw new Error('Unclosed quote in command')
  if (started) out.push(cur)
  return out
}
