import { useState } from 'react'
import { useStore } from '../store'

interface Props { files: { src: string; name: string }[]; label?: string; alwaysAsk?: boolean }

export function FlButton({ files, label = 'Send to FL Studio', alwaysAsk = false }: Props): JSX.Element {
  const { setError } = useStore()
  const [done, setDone] = useState<string | null>(null)

  const send = async (chooseFolder: boolean): Promise<void> => {
    try {
      const r = await window.tvr.exportFiles(files, chooseFolder)
      if (!r.ok) return
      if (r.written.length === 0) { setError('Nothing was exported: the files no longer exist.'); return }
      setDone(`${r.written.length} file${r.written.length === 1 ? '' : 's'} → ${r.dir}${r.skipped ? ` (${r.skipped} skipped)` : ''}`)
      window.tvr.reveal(r.written[0])
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button disabled={files.length === 0} onClick={() => send(alwaysAsk)}
        onContextMenu={(e) => { e.preventDefault(); send(true) }}
        title="Copies files with BPM and key in the name. Right-click to change the folder.">{label}</button>
      {done && <span className="text-[11px] text-mute truncate max-w-[20rem]" title={done}>{done}</span>}
    </span>
  )
}
