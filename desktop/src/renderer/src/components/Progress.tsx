export function Spinner({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg className="spin shrink-0" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.2" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

/** value 0..1; `indeterminate` shows a sliding bar for work with no progress figure (e.g. queued). */
export function ProgressBar({ value, running = true, indeterminate = false, className = '' }: { value: number; running?: boolean; indeterminate?: boolean; className?: string }): JSX.Element {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100)
  return (
    <div className={`h-1.5 bg-sunken rounded-full overflow-hidden ${className}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={indeterminate ? undefined : pct}>
      {indeterminate
        ? <div className="h-full w-1/3 rounded-full bg-accent bar-indeterminate" />
        : <div className={`h-full rounded-full transition-[width] duration-500 ease-out ${running ? 'bar-active' : 'bg-accent'}`} style={{ width: `${pct}%` }} />}
    </div>
  )
}
