import { ReactNode, useEffect, useState } from 'react'

/** Start-up screen: waits for the backend and, on a first packaged launch, shows the one-time setup progress. */
export function Boot({ init, children }: { init: () => Promise<void>; children: ReactNode }): JSX.Element {
  const [state, setState] = useState<'loading' | 'ready' | string>('loading')
  const [setup, setSetup] = useState<{ phase: string; lines: string[] }>({ phase: 'idle', lines: [] })

  useEffect(() => {
    let alive = true
    init().then(() => alive && setState('ready')).catch((e: Error) => alive && setState(e.message))
    return () => { alive = false }
  }, [init])

  useEffect(() => {
    if (state !== 'loading') return
    const poll = (): void => { window.tvr.setupStatus().then(setSetup).catch(() => undefined) }
    poll()
    const t = setInterval(poll, 700)
    return () => clearInterval(t)
  }, [state])

  if (state === 'ready') return <>{children}</>
  const installing = state === 'loading' && setup.phase === 'running'
  return (
    <div className="h-full flex items-center justify-center text-center p-8">
      {state === 'loading' ? (
        <div className="max-w-xl w-full space-y-3">
          <div className="text-sub">{installing ? 'Setting up TVR Mashup Studio (first launch only)…' : 'Starting audio engine…'}</div>
          {installing && (
            <pre role="log" aria-label="Setup progress" className="text-left text-[11px] text-mute bg-sunken border border-edge rounded-lg p-3 max-h-48 overflow-hidden whitespace-pre-wrap select-text">
              {setup.lines.join('\n')}
            </pre>
          )}
        </div>
      ) : (
        <div className="max-w-lg space-y-2"><div className="text-hot text-lg">Backend failed to start</div><div className="text-sub select-text">{state}</div></div>
      )}
    </div>
  )
}
