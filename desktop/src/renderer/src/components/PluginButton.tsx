import { useState } from 'react'
import { useStore } from '../store'

/** Publishes a rendered DAW bundle to the folder the TVR Mashup Player plugin watches. */
export function PluginButton({ artifacts }: { artifacts: string[] }): JSX.Element | null {
  const { setError } = useStore()
  const [done, setDone] = useState<string | null>(null)
  const projectJson = artifacts.find((p) => p.endsWith('/project.json'))
  if (!projectJson) return null // preview renders have no bundle

  const send = async (): Promise<void> => {
    try {
      const r = await window.tvr.sendToPlugin(projectJson)
      if (r.ok) setDone(r.dir)
      else setError(r.error)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button onClick={send} title="Loads the stems into the TVR Mashup Player plugin in FL Studio">Send to plugin</button>
      {done && <span className="text-[11px] text-ok" title={done}>Sent. The plugin reloads automatically.</span>}
    </span>
  )
}
