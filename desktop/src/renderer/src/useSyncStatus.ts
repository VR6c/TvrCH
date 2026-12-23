import { useEffect, useState } from 'react'

/** Name of the open MIDI sync port, or null. Polled because ports can be closed from the Sync panel. */
export function useSyncPort(): string | null {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const poll = (): void => {
      window.tvr.sync.status().then((s) => live && setName(s.open ? s.name : null)).catch(() => undefined)
    }
    poll()
    const t = setInterval(poll, 2000)
    return () => { live = false; clearInterval(t) }
  }, [])
  return name
}
