import { useEffect, useRef, useState } from 'react'
import { api, fileUrl } from '../api'
import { useStore } from '../store'
import type { Track } from '../types'
import { Spinner } from './Progress'
import { Select } from './Select'

type Preset = 'light' | 'heavy' | 'spectral' | 'denoise' | 'dereverb'
const PRESETS: [Preset, string][] = [['light', 'Light'], ['heavy', 'Heavy'], ['spectral', 'Spectral de-bleed'], ['denoise', 'Noise reduction'], ['dereverb', 'De-reverb']]

/** A/B the vocal stem before and after a cleanup preset. Both files play in lock-step; the toggle only mutes one. */
export function CleanupAB({ track }: { track: Track }): JSX.Element {
  const { jobs, addJob, setError } = useStore()
  const [preset, setPreset] = useState<Preset>('spectral')
  const [jobId, setJobId] = useState<string | null>(null)
  const [side, setSide] = useState<'original' | 'cleaned'>('cleaned')
  const [playing, setPlaying] = useState(false)
  const els = useRef<(HTMLAudioElement | null)[]>([null, null])
  const job = jobs.find((j) => j.job_id === jobId)
  const busy = !!job && (job.status === 'queued' || job.status === 'running')
  const files = job?.status === 'completed' && job.artifacts.length === 2 ? job.artifacts : null

  useEffect(() => {
    els.current.forEach((a, i) => { if (a) a.muted = side !== (i === 0 ? 'original' : 'cleaned') })
  }, [side, files])
  useEffect(() => () => els.current.forEach((a) => a?.pause()), [])
  useEffect(() => { setJobId(null); setPlaying(false) }, [track.track_id])

  const prepare = async (): Promise<void> => {
    try {
      setPlaying(false)
      const j = await api.cleanupPreview(track.track_id, preset)
      addJob(j)
      setJobId(j.job_id)
    } catch (e) { setError((e as Error).message) }
  }
  const toggle = async (): Promise<void> => {
    const [a, b] = els.current
    if (!a || !b) return
    if (playing) { a.pause(); b.pause(); setPlaying(false); return }
    b.currentTime = a.currentTime
    try { await Promise.all([a.play(), b.play()]); setPlaying(true) } catch { a.pause(); b.pause() }
  }
  // keep the silent side aligned with the audible one
  const align = (): void => {
    const [a, b] = els.current
    if (a && b && Math.abs(a.currentTime - b.currentTime) > 0.05) b.currentTime = a.currentTime
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="label">Vocal cleanup · A/B</div>
        <Select aria-label="Cleanup preset" className="min-w-[9rem]" value={preset} onChange={(v) => { setPreset(v); setJobId(null) }}
          options={PRESETS.map(([v, l]) => ({ value: v, label: l }))} />
        <button className="!py-0.5 inline-flex items-center gap-1.5" disabled={busy} onClick={prepare}>{busy && <Spinner />}Prepare preview</button>
        {job?.status === 'failed' && <span className="text-hot text-[12px]">{job.message}</span>}
      </div>
      {files && (
        <div className="flex flex-wrap items-center gap-2">
          <button className="primary !py-0.5" onClick={toggle}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
          <div className="flex p-0.5 gap-0.5 rounded-lg bg-sunken" role="group" aria-label="Compare">
            {(['original', 'cleaned'] as const).map((s) => (
              <button key={s} aria-pressed={side === s}
                className={`!border-transparent !shadow-none !py-0 !min-h-0 h-6 capitalize ${side === s ? '!bg-panel shadow-card font-medium' : '!bg-transparent text-sub'}`}
                onClick={() => setSide(s)}>{s}</button>
            ))}
          </div>
          <span className="text-[11px] text-mute">Switch while playing to hear exactly what the preset removes.</span>
          <audio ref={(el) => { els.current[0] = el }} src={fileUrl(files[0])} preload="auto" onTimeUpdate={align} onEnded={() => setPlaying(false)} />
          <audio ref={(el) => { els.current[1] = el }} src={fileUrl(files[1])} preload="auto" />
        </div>
      )}
    </div>
  )
}
