export const CONF_OK = 0.8
export const CONF_WARN = 0.5

export type Level = 'ok' | 'warn' | 'bad'
export const level = (c: number): Level => (c >= CONF_OK ? 'ok' : c >= CONF_WARN ? 'warn' : 'bad')

export function summarize(conf: number[]): { total: number; uncertain: number; weakest: number | null } {
  const bad = conf.map((c, i) => [c, i] as const).filter(([c]) => c < CONF_OK)
  const weakest = bad.length ? bad.reduce((m, x) => (x[0] < m[0] ? x : m))[1] : null
  return { total: conf.length, uncertain: bad.length, weakest }
}
