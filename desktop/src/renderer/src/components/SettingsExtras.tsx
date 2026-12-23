import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { formatBytes } from '../format'
import { useStore } from '../store'
import { useTheme, type ThemePref } from '../theme'
import { notificationsEnabled, setNotificationsEnabled } from '../useBackgroundSignals'
import type { AppSettings, BenchmarkResult, CleanupKind, CleanupResult, HealthReport, StorageUsage, UpdateInfo } from '../types'

const THEMES: [ThemePref, string][] = [['system', 'Match system'], ['light', 'Light'], ['dark', 'Dark']]

export function AppearanceSection({ onShowTour }: { onShowTour?: () => void } = {}): JSX.Element {
  const { pref, setPref } = useTheme()
  const [notify, setNotify] = useState(notificationsEnabled)
  return (
    <section className="space-y-2">
      <div className="label">Appearance &amp; alerts</div>
      <div className="flex p-0.5 gap-0.5 rounded-lg bg-sunken w-fit" role="group" aria-label="Theme">
        {THEMES.map(([v, l]) => (
          <button key={v} aria-pressed={pref === v}
            className={`!border-transparent !shadow-none !py-0.5 !min-h-0 ${pref === v ? '!bg-panel shadow-card font-medium' : '!bg-transparent text-sub'}`}
            onClick={() => setPref(v)}>{l}</button>
        ))}
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={notify} onChange={(e) => { setNotify(e.target.checked); setNotificationsEnabled(e.target.checked) }} />
        Notify me when stems, renders and scans finish while the app is in the background
      </label>
      {onShowTour && <button className="!py-0.5" onClick={onShowTour}>Show the welcome tour again</button>}
    </section>
  )
}

export function UpdatesSection({ settings, onSaved }: { settings: AppSettings; onSaved(s: AppSettings): void }): JSX.Element {
  const { setError } = useStore()
  const [url, setUrl] = useState(settings.update_feed_url)
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const check = async (): Promise<void> => {
    setBusy(true)
    try { setInfo(await api.checkUpdates(await window.tvr.appVersion())) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const save = async (): Promise<void> => {
    try { onSaved(await api.saveSettings({ update_feed_url: url.trim() })) } catch (e) { setError((e as Error).message) }
  }
  return (
    <section className="space-y-2">
      <div className="label">Updates</div>
      <p className="text-[12px] text-mute">Point this at a JSON feed with <span className="font-mono">{'{"version", "url", "notes"}'}</span>. The app tells you when a newer version exists; it never downloads or installs anything by itself.</p>
      <div className="flex gap-2">
        <input className="flex-1 min-w-0" aria-label="Update feed URL" placeholder="https://example.com/tvr-feed.json" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button disabled={url.trim() === settings.update_feed_url} onClick={save}>Save</button>
        <button disabled={busy || !settings.update_feed_url} onClick={check}>Check now</button>
      </div>
      {info && (
        <div role="status" className="text-[12px]">
          {info.available
            ? <>Version <b>{info.latest}</b> is available (you have {info.current}). {info.url && <button className="!py-0" onClick={() => void window.tvr.openExternal(info.url!)}>Open download page</button>}</>
            : <>You are up to date ({info.current}).</>}
        </div>
      )}
    </section>
  )
}

const KINDS: [CleanupKind, string, string][] = [
  ['stretch_cache', 'Stretch / pitch cache', 'Re-created automatically the next time you render'],
  ['old_previews', 'Old preview renders', 'Stereo previews you rendered earlier'],
  ['orphan_stems', 'Unreferenced stems', 'Stem folders the library no longer points to'],
  ['old_bundles', 'Old DAW bundles', 'Exported bundles: only tick this if you have already imported them']
]

export function StorageSection(): JSX.Element {
  const { setError } = useStore()
  const [usage, setUsage] = useState<StorageUsage | null>(null)
  const [kinds, setKinds] = useState<CleanupKind[]>(['stretch_cache', 'old_previews', 'orphan_stems'])
  const [days, setDays] = useState(30)
  const [plan, setPlan] = useState<CleanupResult | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const refresh = useCallback(() => { api.storage().then(setUsage).catch((e) => setError((e as Error).message)) }, [setError])
  useEffect(refresh, [refresh])

  const toggle = (k: CleanupKind): void => { setPlan(null); setDone(null); setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k])) }
  const preview = async (): Promise<void> => {
    try { setPlan(await api.cleanup(kinds, days, true)); setDone(null) } catch (e) { setError((e as Error).message) }
  }
  const free = async (): Promise<void> => {
    try {
      const r = await api.cleanup(kinds, days, false)
      setPlan(null)
      setDone(`Freed ${formatBytes(r.freed_bytes)} from ${r.count} item${r.count === 1 ? '' : 's'}.`)
      refresh()
    } catch (e) { setError((e as Error).message) }
  }

  return (
    <section className="space-y-2">
      <div className="label">Disk usage</div>
      {usage && (
        <div className="space-y-1 text-[12px]">
          <div className="font-medium">{formatBytes(usage.total)} in total · database {formatBytes(usage.database)} · logs {formatBytes(usage.logs)}</div>
          <table className="w-full text-left">
            <thead className="text-mute"><tr><th>Project</th><th>Audio</th><th>Stems</th><th>Renders</th><th>Cache</th></tr></thead>
            <tbody>
              {usage.projects.map((p) => (
                <tr key={p.project_id}><td className="truncate max-w-[7rem]">{p.project_id}</td><td>{formatBytes(p.raw)}</td><td>{formatBytes(p.stems)}</td><td>{formatBytes(p.renders)}</td><td>{formatBytes(p.stretch_cache)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <fieldset className="space-y-1">
        <legend className="text-sub mb-1">Free space</legend>
        {KINDS.map(([k, label, hint]) => (
          <label key={k} className="flex items-start gap-2" title={hint}>
            <input type="checkbox" className="mt-0.5" checked={kinds.includes(k)} onChange={() => toggle(k)} />
            <span>{label}<span className="block text-[11px] text-mute">{hint}</span></span>
          </label>
        ))}
        <label className="flex items-center gap-2 pt-1">Older than
          <input type="number" min={0} max={3650} className="w-16" aria-label="Older than days" value={days} onChange={(e) => { setPlan(null); setDays(Math.max(0, +e.target.value || 0)) }} />days
        </label>
      </fieldset>
      <div className="flex items-center gap-2">
        <button disabled={!kinds.length} onClick={preview}>See what would be freed</button>
        {plan && <button className="danger" disabled={plan.count === 0} onClick={free}>Free {formatBytes(plan.freed_bytes)}</button>}
      </div>
      {plan && <div role="status" className="text-[12px] text-sub">{plan.count === 0 ? 'Nothing matches.' : `${plan.count} item${plan.count === 1 ? '' : 's'}, ${formatBytes(plan.freed_bytes)}. Original audio, MIDI and arrangements are never touched.`}</div>}
      {done && <div role="status" className="text-[12px] text-ok">{done}</div>}
    </section>
  )
}

export function BackupSection(): JSX.Element {
  const { addJob, setError } = useStore()
  const [audio, setAudio] = useState(false)
  const [pending, setPending] = useState<string | null>(null)
  const backup = async (): Promise<void> => {
    const path = await window.tvr.saveBackupPath()
    if (!path) return
    try { addJob(await api.backup(path, audio)) } catch (e) { setError((e as Error).message) }
  }
  const pick = async (): Promise<void> => { setPending(await window.tvr.openBackupPath()) }
  const restore = async (): Promise<void> => {
    if (!pending) return
    try { addJob(await api.restore(pending)) } catch (e) { setError((e as Error).message) }
    setPending(null)
  }
  return (
    <section className="space-y-2">
      <div className="label">Backup &amp; restore</div>
      <p className="text-[12px] text-mute">A backup holds your library, analyses, cue points, arrangements and MIDI. Restoring merges it into the current library and rebuilds audio from the original files when they still exist.</p>
      <label className="flex items-center gap-2"><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />Include audio and stems (much larger)</label>
      <div className="flex gap-2"><button onClick={backup}>Back up…</button><button onClick={pick}>Restore…</button></div>
      {pending && (
        <div role="alert" className="card !py-2 !border-accent/40 text-[12px] space-y-1.5">
          <div className="break-all">Restore from <span className="font-mono">{pending}</span>? Tracks with the same ID are replaced.</div>
          <div className="flex gap-2"><button className="primary !py-0.5" onClick={restore}>Restore</button><button className="!py-0.5" onClick={() => setPending(null)}>Cancel</button></div>
        </div>
      )}
    </section>
  )
}

export function BenchmarkSection(): JSX.Element {
  const { addJob, jobs, setError } = useStore()
  const [last, setLast] = useState<BenchmarkResult | null>(null)
  const job = jobs.find((j) => j.type === 'benchmark')
  const running = !!job && (job.status === 'queued' || job.status === 'running')
  useEffect(() => { api.lastBenchmark().then(setLast).catch(() => undefined) }, [job?.status])
  const run = async (): Promise<void> => {
    try { addJob(await api.benchmark()) } catch (e) { setError((e as Error).message) }
  }
  return (
    <section className="space-y-2">
      <div className="label">Stem separation speed</div>
      <button disabled={running} onClick={run}>{running ? `Running… ${Math.round((job?.progress ?? 0) * 100)}%` : 'Run benchmark'}</button>
      {last ? (
        <div role="status" className="text-[12px] text-sub">
          <b>{last.speed}×</b> real time on {last.device} with {last.model}: about {Math.max(1, Math.round(last.minutes_per_4min_track * 60))} s per 4-minute track. The first run includes loading the model.
        </div>
      ) : <div className="text-[12px] text-mute">Times a real separation of 20 s of audio with your current model and device.</div>}
      {job?.status === 'failed' && <div className="text-[12px] text-hot">{job.error_code} {job.message}</div>}
    </section>
  )
}

const PLACEHOLDER_HELP: Record<string, string> = {
  title_a: 'track A title', title_b: 'track B title', bpm: 'target BPM', key: "A's key", camelot: "A's Camelot code", date: 'date', time: 'time', format: 'audio format'
}

export function NamingSection({ settings, onSaved }: { settings: AppSettings; onSaved(s: AppSettings): void }): JSX.Element {
  const { setError } = useStore()
  const [template, setTemplate] = useState(settings.export_name_template)
  const [preview, setPreview] = useState<{ name?: string; error?: string; placeholders?: string[] }>({})

  // Live preview from the same code that names the files, so what you see is what you get.
  useEffect(() => {
    let alive = true
    const t = setTimeout(() => {
      api.namingPreview(template)
        .then((r) => { if (alive) setPreview({ name: r.name, placeholders: r.placeholders }) })
        .catch((e) => { if (alive) setPreview((p) => ({ placeholders: p.placeholders, error: (e as Error).message.replace(/^\d+:\s*/, '') })) })
    }, 250)
    return () => { alive = false; clearTimeout(t) }
  }, [template])

  const save = async (): Promise<void> => {
    try { onSaved(await api.saveSettings({ export_name_template: template })) } catch (e) { setError((e as Error).message) }
  }
  return (
    <section className="space-y-2">
      <div className="label">Export file names</div>
      <div className="flex gap-2">
        <input className="flex-1 min-w-0 font-mono" aria-label="Name template" value={template} onChange={(e) => setTemplate(e.target.value)} />
        <button disabled={!!preview.error || !template.trim() || template === settings.export_name_template} onClick={save}>Save</button>
      </div>
      {preview.error
        ? <div role="alert" className="text-[12px] text-hot">{preview.error}</div>
        : preview.name !== undefined && <div className="text-[12px] text-sub">Looks like: <span className="font-mono">{preview.name}_preview.wav</span></div>}
      <div className="flex flex-wrap gap-1">
        {(preview.placeholders ?? Object.keys(PLACEHOLDER_HELP)).map((p) => (
          <button key={p} className="!py-0 !px-1.5 font-mono text-[11px]" title={PLACEHOLDER_HELP[p] ?? p} onClick={() => setTemplate((t) => `${t}{${p}}`)}>{`{${p}}`}</button>
        ))}
      </div>
      <p className="text-[11px] text-mute">An existing export is never overwritten: a repeat gets “(2)”, “(3)”…</p>
    </section>
  )
}

const ICON: Record<string, [string, string]> = { ok: ['✓', 'text-ok'], warn: ['!', 'text-hot'], fail: ['✗', 'text-hot'] }

export function HealthSection(): JSX.Element {
  const { addJob, jobs, setError } = useStore()
  const [report, setReport] = useState<HealthReport | null>(null)
  const job = jobs.find((j) => j.type === 'health')
  const running = !!job && (job.status === 'queued' || job.status === 'running')
  useEffect(() => { try { api.lastHealth().then(setReport).catch(() => undefined) } catch { /* backend unavailable */ } }, [job?.status])
  const run = async (deep: boolean): Promise<void> => {
    try { addJob(await api.health(deep)) } catch (e) { setError((e as Error).message) }
  }
  const bad = report?.results.filter((r) => r.status !== 'ok').length ?? 0
  return (
    <section className="space-y-2">
      <div className="label">Health check</div>
      <div className="flex flex-wrap gap-2">
        <button disabled={running} onClick={() => run(false)}>{running ? `Checking… ${Math.round((job?.progress ?? 0) * 100)}%` : 'Run health check'}</button>
        <button disabled={running} onClick={() => run(true)} title="Also separates a few seconds of audio to test the stem model end to end">Deep check</button>
      </div>
      {job?.status === 'failed' && <div className="text-[12px] text-hot">{job.error_code} {job.message}</div>}
      {report && (
        <>
          <div role="status" className={`text-[12px] ${bad ? 'text-hot' : 'text-ok'}`}>
            {bad ? `${bad} thing${bad === 1 ? '' : 's'} need attention.` : 'Everything checks out.'}{report.deep ? ' (deep check)' : ''}
          </div>
          <ul className="space-y-1" aria-label="Health results">
            {report.results.map((r) => (
              <li key={r.id} className="text-[12px]">
                <div className="flex items-baseline gap-2">
                  <span className={`${ICON[r.status][1]} font-mono w-3`} aria-label={r.status}>{ICON[r.status][0]}</span>
                  <span className="w-28 shrink-0 font-medium">{r.label}</span>
                  <span className="text-mute flex-1 break-words">{r.detail}</span>
                </div>
                {r.status !== 'ok' && r.fix && <div className="pl-5 text-sub">Fix: <span className="font-mono select-text">{r.fix}</span></div>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
