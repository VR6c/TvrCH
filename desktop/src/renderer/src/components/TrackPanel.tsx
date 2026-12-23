import { useEffect, useRef, useState } from 'react'
import { TapTempo } from '../tapTempo'
import { api } from '../api'
import { ProgressBar, Spinner } from './Progress'
import { useStore } from '../store'
import type { ChordEvent, Track } from '../types'
import { ChordRoll } from './ChordRoll'
import { MidiPanel } from './MidiPanel'
import { StemPlayer } from './StemPlayer'
import { FlButton } from './FlButton'
import { SyncPanel } from './SyncPanel'
import { flName } from '../flExport'
import { Waveform } from './Waveform'
import { CleanupAB } from './CleanupAB'
import { CueList } from './CueList'
import { ChordSuggest } from './ChordSuggest'
import { ProgressionPicker } from './ProgressionPicker'

export function TrackPanel({ track }: { track: Track }): JSX.Element {
  const { refresh, addJob, setError, stemsFor, jobs } = useStore()
  const a = track.analysis
  const [bpm, setBpm] = useState('')
  const [key, setKey] = useState('')
  const [chordText, setChordText] = useState('')
  const [snap, setSnap] = useState(true)
  const tapper = useRef(new TapTempo())
  const [taps, setTaps] = useState(0)

  useEffect(() => {
    setBpm(a?.bpm_override?.toString() ?? '')
    setKey(a?.key_override ?? '')
    setChordText((a?.chords ?? []).map((c) => c.symbol).join(' '))
  }, [a?.bpm_override, a?.key_override, a?.chords])

  const patch = async (body: Record<string, unknown>): Promise<void> => {
    try {
      await api.patchAnalysis(track.track_id, body)
      await refresh()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      const j = (await fn()) as never
      addJob(j)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const tap = (): void => {
    const v = tapper.current.tap(performance.now())
    setTaps(tapper.current.count)
    if (v !== null) setBpm(String(v))
  }
  const setDownbeat = async (t: number): Promise<void> => {
    if (!snap) return patch({ downbeat_override: +t.toFixed(4) })
    try {
      await api.snapDownbeat(track.track_id, t)
      await refresh()
    } catch (e) { setError((e as Error).message) }
  }

  const saveChords = (): void => {
    // one chord per bar; the text box is the editable draft (spec 2.4)
    const chords: ChordEvent[] = chordText.split(/[\s,|]+/).filter(Boolean).map((s, i) => ({ bar: i + 1, beats: 4, symbol: s }))
    void patch({ chords })
  }

  const stems = stemsFor(track.track_id)
  const busy = (type: string): boolean => jobs.some((j) => j.type === type && j.track_id === track.track_id && ['queued', 'running'].includes(j.status))
  const activeJob = jobs.find((j) => j.track_id === track.track_id && ['queued', 'running'].includes(j.status))
  const L = track.loudness

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-xl font-semibold truncate max-w-full">{track.title}</h2>
        <span className="text-mute">{Math.floor(track.metadata.duration_sec / 60)}:{String(Math.round(track.metadata.duration_sec % 60)).padStart(2, '0')}</span>
        <span className="font-mono text-mute">peak {L.peak_dbfs} dBFS</span>
        {L.lufs !== null && <span className="font-mono text-mute">{L.lufs} LUFS</span>}
        {L.clipping && <span className="text-hot">⚠ {L.clipped_samples} clipped samples</span>}
        <div className="flex-1 hidden min-[900px]:block" />
        <button className="inline-flex items-center gap-1.5" disabled={busy('analyze')} onClick={() => run(() => api.analyze(track.track_id))}>{busy('analyze') && <Spinner />}Analyze</button>
        <button className="primary inline-flex items-center gap-1.5" disabled={busy('separate')} onClick={() => run(() => api.separate(track.track_id))}>
          {busy('separate') && <Spinner />}{stems ? 'Re-run stems (cached)' : 'Separate stems'}
        </button>
      </div>

      {activeJob && (
        <div className="anim-drop card !py-2.5 space-y-1.5">
          <div className="flex items-center gap-2 text-[12px]"><Spinner /><span className="font-medium">{activeJob.type}</span><span className="text-mute truncate flex-1">{activeJob.message}</span><span className="font-mono text-sub">{Math.round(activeJob.progress * 100)}%</span></div>
          <ProgressBar value={activeJob.progress} indeterminate={activeJob.status === 'queued'} />
        </div>
      )}

      <Waveform
        track={track}
        analysis={a}
        onNudge={(d) => void patch({ downbeat_override: Math.max(0, +((a?.downbeat_sec ?? 0) + d).toFixed(4)) })}
        onSetDownbeat={(t) => void setDownbeat(t)}
        cues={a?.cues ?? []}
        onAddCue={(sec) => void patch({ cues: [...(a?.cues ?? []), { sec: +sec.toFixed(2), label: `Cue ${(a?.cues.length ?? 0) + 1}` }] })}
      />
      <label className="flex items-center gap-1.5 text-[12px] text-mute -mt-2">
        <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
        Snap a clicked downbeat to the nearest kick / transient (±60 ms)
      </label>
      {a?.tempo_drift_pct != null && a.tempo_drift_pct > 3 && (
        <div role="alert" className="card !py-2.5 !border-hot/40 !bg-hot/5 text-hot text-[12px]">
          The beat grid wobbles by about {a.tempo_drift_pct}%, so this track may not have a constant tempo. Check the grid against the waveform, then tap or type the BPM and nudge the downbeat if it drifts.
        </div>
      )}

      <CueList cues={a?.cues ?? []} duration={track.metadata.duration_sec} onChange={(cues) => void patch({ cues })} />

      <div className="grid grid-cols-1 min-[900px]:grid-cols-2 gap-3">
        <div className="card space-y-3">
          <div className="label">Tempo</div>
          <div className="flex items-end gap-3">
            <div className="text-4xl font-semibold tabular-nums tracking-tight">{a?.bpm ?? '—'}</div>
            <div className="text-mute pb-1">detected {a?.bpm_detected ?? '—'}{a?.bpm_override ? ' · overridden' : ''}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input className="w-24" placeholder="override" value={bpm} onChange={(e) => setBpm(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && bpm && patch({ bpm_override: +bpm })} />
            <button disabled={!bpm} onClick={() => patch({ bpm_override: +bpm })}>Set</button>
            <button onClick={tap} title="Tap along with the beat (3+ taps); then press Set" aria-label="Tap tempo">{taps > 0 ? `Tap · ${taps}` : 'Tap'}</button>
            <div className="flex-1" />
            {([0.5, 1, 2] as const).map((s) => (
              <button key={s} className={a?.bpm_scale === s ? 'primary' : ''} onClick={() => patch({ bpm_scale: s })}>
                {s === 1 ? '1×' : `${s}×`}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-mute">Half-time tracks (≈68) → 2× puts them in the 136–145 Vinahouse range.</div>
        </div>

        <div className="card space-y-3">
          <div className="label">Key</div>
          <div className="flex items-end gap-3">
            <div className="text-4xl font-semibold tracking-tight">{a?.key ?? '—'}</div>
            <div className="text-accent text-xl pb-0.5">{a?.camelot ?? ''}</div>
            <div className="text-mute pb-1">detected {a?.key_detected ?? '—'}{a?.key_override ? ' · overridden' : ''}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input className="w-24" placeholder="e.g. Em, G" value={key} onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key && patch({ key_override: key })} />
            <button disabled={!key} onClick={() => patch({ key_override: key })}>Set</button>
            <div className="flex-1" />
            <button disabled={!a?.bpm_override && !a?.key_override && a?.downbeat_override == null}
              onClick={() => patch({ clear: ['bpm_override', 'key_override', 'downbeat_override'] })}>Clear overrides</button>
          </div>
          <div className="text-[11px] text-mute">Auto-detection is advisory — confirm before locking pitch shifts.</div>
        </div>
      </div>

      <div className="card space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="label flex-1 min-w-[12rem]">Chord draft · one chord per bar{a?.chords_edited ? ' · edited by hand' : ''}</div>
          <button onClick={saveChords}>Save chords</button>
        </div>
        <textarea className="w-full h-16 font-mono" aria-label="Chord draft" value={chordText} onChange={(e) => setChordText(e.target.value)}
          placeholder="Em C G D  — Chordify imports can be pasted here" />
        <ProgressionPicker keyName={a?.key ?? null} onPick={(c) => setChordText(c.join(' '))} />
        <ChordSuggest text={chordText} keyName={a?.key ?? null} onChange={setChordText} />
        <ChordRoll track={track} />
      </div>

      {stems && (
        <div className="card space-y-3">
          <div className="flex items-center gap-2">
            <div className="label flex-1">Stems · drag a stem into FL Studio</div>
            <FlButton files={stems.map((p) => ({ src: p, name: flName(p, track, track.title ?? 'track') }))} />
          </div>
          <StemPlayer key={track.track_id + stems.join('|')} paths={stems} duration={track.metadata.duration_sec} bpm={a?.bpm} downbeatSec={a?.downbeat_sec} />
          <CleanupAB track={track} />
        </div>
      )}

      <SyncPanel />

      <MidiPanel track={track} />
    </div>
  )
}
