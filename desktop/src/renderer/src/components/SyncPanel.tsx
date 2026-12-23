import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { Select } from './Select'

export function SyncPanel(): JSX.Element {
  const { setError } = useStore()
  const [ports, setPorts] = useState<string[]>([])
  const [sel, setSel] = useState('')
  const [openName, setOpenName] = useState<string | null>(null)
  const isWin = navigator.userAgent.includes('Windows')

  const refresh = async (): Promise<void> => {
    setPorts(await window.tvr.sync.ports())
    const s = await window.tvr.sync.status()
    setOpenName(s.open ? s.name : null)
  }
  useEffect(() => { void refresh() }, [])

  const connect = async (): Promise<void> => {
    const r = await window.tvr.sync.open(sel || null)
    if (r.ok) await refresh()
    else setError(r.error)
  }
  const disconnect = async (): Promise<void> => { await window.tvr.sync.close(); await refresh() }

  return (
    <div className="card space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="label flex-1 min-w-[12rem]">FL Studio sync · MIDI clock + transport</div>
        {openName ? (
          <>
            <span className="text-ok text-[12px]">● sending on “{openName}”</span>
            <button onClick={disconnect}>Disconnect</button>
          </>
        ) : (
          <>
            <Select value={sel} onChange={setSel} aria-label="MIDI output port"
              options={[{ value: '', label: isWin ? 'Pick a loopMIDI port…' : 'Create virtual port (TVR Mashup Sync)' }, ...ports.map((p) => ({ value: p, label: p }))]} />
            <button onClick={refresh} aria-label="Rescan MIDI ports">Rescan</button>
            <button className="primary" disabled={isWin && !sel} onClick={connect}>Connect</button>
          </>
        )}
      </div>
      <div className="text-[11px] text-mute">
        In FL Studio: Options → MIDI Settings → enable the input “{openName ?? 'TVR Mashup Sync'}” and turn on its sync / song-position
        options. Play and stop on the stem player then drive FL’s transport at the track’s BPM.
        {isWin && ' Windows needs a loopMIDI port first.'}
      </div>
    </div>
  )
}
