import { useEffect, useState } from 'react'
import { api } from '../api'
import { useStore } from '../store'
import type { AppSettings } from '../types'
import { Select } from './Select'
import { AppearanceSection, BackupSection, BenchmarkSection, HealthSection, NamingSection, StorageSection, UpdatesSection } from './SettingsExtras'

const DEVICE_LABEL: Record<string, string> = { auto: 'Auto (Apple GPU, falls back to CPU)', cpu: 'CPU only', mps: 'Apple GPU (MPS)' }
const TOOL_HELP: Record<keyof AppSettings['tools'], string> = {
  ffmpeg: 'brew install ffmpeg', rubberband: 'brew install rubberband', demucs: "pip install -e '.[stems]'"
}

export function SettingsPanel({ onShowTour }: { onShowTour?: () => void } = {}): JSX.Element {
  const { setError } = useStore()
  const [s, setS] = useState<AppSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [packaged, setPackaged] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [installLog, setInstallLog] = useState<string[]>([])

  useEffect(() => { api.settings().then(setS).catch((e) => setError((e as Error).message)) }, [setError])
  useEffect(() => { window.tvr.isPackaged().then(setPackaged).catch(() => undefined) }, [])

  // Stem separation is an optional multi-GB install in the packaged app: run it here and show pip's progress.
  useEffect(() => {
    if (!installing) return
    const t = setInterval(() => { window.tvr.setupStatus().then((st) => setInstallLog(st.lines.slice(-4))).catch(() => undefined) }, 1000)
    return () => clearInterval(t)
  }, [installing])
  const installStems = async (): Promise<void> => {
    setInstalling(true)
    const r = await window.tvr.installStems()
    setInstalling(false)
    if (r.ok) setS(await api.settings())
    else setError(r.error)
  }

  const save = async (body: Parameters<typeof api.saveSettings>[0]): Promise<void> => {
    setBusy(true)
    try { setS(await api.saveSettings(body)) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const addFolder = async (): Promise<void> => {
    const dir = await window.tvr.openFolder()
    if (dir && s && !s.read_roots.includes(dir)) await save({ read_roots: [...s.read_roots, dir] })
  }

  if (!s) return <div className="p-4 text-mute">Loading settings…</div>
  return (
    <div className="h-full overflow-y-auto p-4 space-y-5">
      <section className="space-y-2">
        <div className="label">Library folders</div>
        <p className="text-[12px] text-mute">The studio can only read audio from these folders (scans, imports and drag-and-drop).</p>
        <ul className="space-y-1">
          {s.read_roots.map((r) => (
            <li key={r} className="flex items-center gap-2">
              <span className="flex-1 truncate font-mono text-[12px]" title={r}>{r}</span>
              <button className="danger !py-0" disabled={busy || s.read_roots_locked || s.read_roots.length < 2}
                aria-label={`Remove ${r}`} onClick={() => save({ read_roots: s.read_roots.filter((x) => x !== r) })}>Remove</button>
            </li>
          ))}
        </ul>
        <button disabled={busy || s.read_roots_locked} onClick={addFolder}>Add folder…</button>
        {s.read_roots_locked && <p className="text-[12px] text-mute">Pinned by the TVR_READ_ROOTS environment variable. Unset it to edit folders here.</p>}
      </section>

      <section className="space-y-2">
        <div className="label">Stem separation</div>
        <label className="flex items-center gap-2">
          <span className="w-16 text-sub">Model</span>
          <Select className="flex-1" aria-label="Stem model" value={s.stem_model} disabled={busy}
            onChange={(v) => save({ stem_model: v })} options={s.stem_models.map((m) => ({ value: m, label: m }))} />
        </label>
        <label className="flex items-center gap-2">
          <span className="w-16 text-sub">Device</span>
          <Select className="flex-1" aria-label="Separation device" value={s.device} disabled={busy}
            onChange={(v) => save({ device: v })} options={s.devices.map((d) => ({ value: d, label: DEVICE_LABEL[d] ?? d }))} />
        </label>
        <p className="text-[12px] text-mute">Stems are cached per model, so switching models re-separates tracks the first time and keeps the old results.</p>
      </section>

      <section className="space-y-2">
        <div className="label">Required tools</div>
        <ul className="space-y-1">
          {(Object.keys(s.tools) as (keyof AppSettings['tools'])[]).map((k) => (
            <li key={k} className="flex items-center gap-2">
              <span className={s.tools[k] ? 'text-ok' : 'text-hot'} aria-hidden="true">{s.tools[k] ? '✓' : '✗'}</span>
              <span className="w-24">{k}</span>
              <span className="text-[12px] text-mute">{s.tools[k] ? 'found' : `missing — ${TOOL_HELP[k]}`}</span>
              {k === 'demucs' && !s.tools.demucs && packaged && (
                <button className="!py-0 ml-auto" disabled={installing} onClick={installStems}>{installing ? 'Installing…' : 'Install'}</button>
              )}
            </li>
          ))}
        </ul>
        {installing && <pre role="log" aria-label="Install progress" className="text-[11px] text-mute bg-sunken border border-edge rounded-lg p-2 whitespace-pre-wrap select-text">{installLog.join('\n') || 'Starting…'}</pre>}
      </section>

      <HealthSection />
      <BenchmarkSection />
      <AppearanceSection onShowTour={onShowTour} />
      <NamingSection key={s.export_name_template} settings={s} onSaved={setS} />
      <UpdatesSection key={s.update_feed_url} settings={s} onSaved={setS} />
      <StorageSection />
      <BackupSection />

      <section className="space-y-1">
        <div className="label">Locations</div>
        {([['Projects', s.projects_root], ['Data & logs', s.data_dir]] as const).map(([n, p]) => (
          <div key={n} className="flex items-center gap-2">
            <span className="w-24 text-sub">{n}</span>
            <span className="flex-1 truncate font-mono text-[12px]" title={p}>{p}</span>
            <button className="!py-0" onClick={() => window.tvr.reveal(p)}>Reveal</button>
          </div>
        ))}
      </section>
    </div>
  )
}
