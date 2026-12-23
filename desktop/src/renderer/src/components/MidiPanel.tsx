import { useEffect, useState } from 'react'
import { api } from '../api'
import { fileSafe } from '../format'
import { useStore } from '../store'
import type { BassPreset, MashupShift, Track } from '../types'
import { FlButton } from './FlButton'
import { MidiPreview } from './MidiPreview'
import { PianoRoll } from './PianoRoll'
import { Select } from './Select'

type Mode = 'offbeat_donk' | 'drop_anchor_em' | 'drop_anchor_g' | 'root_sustained'
type Voicing = 'close' | 'spread' | 'drop2' | 'power'
type ChordStyle = 'block' | 'arp_up' | 'arp_down' | 'arp_updown' | 'alberti'
type LeadStyle = 'pluck' | 'stab' | 'sustained'

export function MidiPanel({ track }: { track: Track }): JSX.Element {
  const { addJob, setError, jobs, stemsFor } = useStore()
  const a = track.analysis
  const [bpm, setBpm] = useState<number>(a?.bpm ?? 140)
  const [bars, setBars] = useState(8)
  const [mode, setMode] = useState<Mode>('offbeat_donk')
  const [octave, setOctave] = useState(2)
  const [side, setSide] = useState(false)
  const [chords, setChords] = useState(true)
  const [voicing, setVoicing] = useState<Voicing>('close')
  const [style, setStyle] = useState<ChordStyle>('block')
  const [arp, setArp] = useState<0.5 | 0.25>(0.25)
  const [lead, setLead] = useState(false)
  const [leadStyle, setLeadStyle] = useState<LeadStyle>('pluck')
  const [seed, setSeed] = useState('1') // text, so the box can be cleared while typing a new number
  const [combined, setCombined] = useState(false)
  const [counter, setCounter] = useState(false)
  const [preset, setPreset] = useState('')
  const [presets, setPresets] = useState<BassPreset[]>([])
  const [transpose, setTranspose] = useState('0')
  const [shifts, setShifts] = useState<MashupShift[]>([])
  const [tempoMap, setTempoMap] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [saved, setSaved] = useState<string[]>([])

  useEffect(() => { api.bassPresets().then(setPresets).catch(() => undefined) }, [])
  useEffect(() => { api.mashupShift(track.track_id).then(setShifts).catch(() => undefined) }, [track.track_id])
  const hasChords = (a?.chords.length ?? 0) > 0
  const done = (type: string): string[] =>
    jobs.find((j) => j.type === type && j.track_id === track.track_id && j.status === 'completed')?.artifacts ?? []
  const files = [...new Set([...done('midi'), ...done('melody'), ...saved])]
  const busyMelody = jobs.some((j) => j.type === 'melody' && j.track_id === track.track_id && ['queued', 'running'].includes(j.status))
  const needsChords = lead || combined || counter
  const chosen = presets.find((p) => p.name === preset)

  const go = async (): Promise<void> => {
    try {
      addJob(
        await api.midi({
          project_id: track.project_id,
          name: fileSafe(track.title),
          track_id: track.track_id,
          use_track_tempo_map: tempoMap,
          spec: {
            bpm, bars, bass_mode: mode, bass_octave: octave, include_sidechain_trigger: side,
            outputs: [
              ...(chords && hasChords ? ['chords'] : []), 'bass', ...(lead && hasChords ? ['lead'] : []),
              ...(counter && hasChords ? ['counter'] : []), ...(combined ? ['combined'] : [])
            ],
            ...(preset ? { bass_preset: preset } : {}),
            transpose: Math.max(-24, Math.min(24, parseInt(transpose, 10) || 0)),
            voicing, chord_style: style, arp_rate: arp, lead_style: leadStyle, seed: Math.max(1, parseInt(seed, 10) || 1)
          }
        })
      )
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const extract = async (): Promise<void> => {
    try { addJob(await api.melody(track.track_id)) } catch (e) { setError((e as Error).message) }
  }

  return (
    <div className="card space-y-3">
      <div className="label">MIDI · chords &amp; Vinahouse bass</div>
      <div className="grid grid-cols-2 min-[900px]:grid-cols-4 gap-3 items-end">
        <label className="space-y-1"><div className="label">BPM</div>
          <input type="number" className="w-full" value={bpm} onChange={(e) => setBpm(+e.target.value)} /></label>
        <label className="space-y-1"><div className="label">Bars</div>
          <input type="number" min={1} max={512} className="w-full" value={bars} onChange={(e) => setBars(+e.target.value)} /></label>
        <label className="space-y-1"><div className="label">Bass octave</div>
          <input type="number" min={0} max={6} className="w-full" value={octave} onChange={(e) => setOctave(+e.target.value)} /></label>
        <label className="space-y-1"><div className="label">Bass mode</div>
          <Select className="w-full" aria-label="Bass mode" value={mode} disabled={!!preset} onChange={setMode}
            options={[{ value: 'offbeat_donk', label: 'Off-beat donk' }, { value: 'drop_anchor_em', label: 'Drop anchor · Em (E2)' },
              { value: 'drop_anchor_g', label: 'Drop anchor · G (G2)' }, { value: 'root_sustained', label: 'Root sustained' }]} /></label>
      </div>
      {presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2"><span className="label">Bass shape</span>
            <Select aria-label="Bass shape" className="min-w-[12rem]" value={preset} onChange={setPreset}
              options={[{ value: '', label: 'Use the bass mode above' }, ...presets.map((p) => ({ value: p.name, label: p.label }))]} /></label>
          {chosen && (
            <>
              <span className="text-[12px] text-mute flex-1 min-w-[10rem]">{chosen.desc}</span>
              <div role="img" aria-label={`Pattern: ${chosen.label}`} className="grid gap-px" style={{ gridTemplateColumns: 'repeat(16, 8px)' }}>
                {Array.from({ length: 16 }, (_, s) => {
                  const hit = chosen.steps.some(([st, len]) => s >= st && s < st + len)
                  return <div key={s} className={`h-4 rounded-[1px] ${hit ? 'bg-accent' : s % 4 === 0 ? 'bg-edge' : 'bg-sunken'}`} />
                })}
              </div>
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-1.5"><span className="label">Transpose</span>
          <input type="number" aria-label="Transpose semitones" className="w-16" min={-24} max={24} value={transpose} onChange={(e) => setTranspose(e.target.value)} /> st
        </label>
        {shifts.filter((s) => s.shift_semitones !== 0).slice(0, 3).map((s) => (
          <button key={`${s.with_track}`} className="!py-0 text-[12px]" title="Transpose the MIDI by the pitch shift this track has in that saved mashup"
            onClick={() => setTranspose(String(s.shift_semitones))}>
            Match mashup with {s.with_title ?? 'another track'} ({s.shift_semitones > 0 ? '+' : ''}{s.shift_semitones})
          </button>
        ))}
        <label className="flex items-center gap-1.5" title="Writes the track's own tempo changes into the file so the MIDI stays on the beat">
          <input type="checkbox" checked={tempoMap} onChange={(e) => setTempoMap(e.target.checked)} />Follow the track's tempo changes
        </label>
      </div>
      <div className="grid grid-cols-2 min-[900px]:grid-cols-4 gap-3 items-end">
        <label className="space-y-1"><div className="label">Chord voicing</div>
          <Select className="w-full" aria-label="Chord voicing" value={voicing} onChange={setVoicing}
            options={[{ value: 'close', label: 'Close' }, { value: 'spread', label: 'Spread (open)' }, { value: 'drop2', label: 'Drop 2' }, { value: 'power', label: 'Power (root + 5th)' }]} /></label>
        <label className="space-y-1"><div className="label">Chord pattern</div>
          <Select className="w-full" aria-label="Chord pattern" value={style} onChange={setStyle}
            options={[{ value: 'block', label: 'Block chords' }, { value: 'arp_up', label: 'Arpeggio up' }, { value: 'arp_down', label: 'Arpeggio down' },
              { value: 'arp_updown', label: 'Arpeggio up-down' }, { value: 'alberti', label: 'Alberti' }]} /></label>
        <label className="space-y-1"><div className="label">Arp speed</div>
          <Select className="w-full" aria-label="Arp speed" disabled={style === 'block'} value={String(arp)} onChange={(v) => setArp(+v as 0.5 | 0.25)}
            options={[{ value: '0.5', label: '1/8 notes' }, { value: '0.25', label: '1/16 notes' }]} /></label>
        <label className="space-y-1"><div className="label">Lead style · seed</div>
          <div className="flex gap-1.5">
            <Select className="flex-1 min-w-0" aria-label="Lead style" disabled={!lead} value={leadStyle} onChange={setLeadStyle}
              options={[{ value: 'pluck', label: 'Pluck' }, { value: 'stab', label: 'Stab' }, { value: 'sustained', label: 'Sustained' }]} />
            <input type="number" className="w-16" aria-label="Lead seed" disabled={!lead} min={1} value={seed} onChange={(e) => setSeed(e.target.value)}
              title="Change the seed for a different melody; the same seed always gives the same one" />
          </div></label>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-1.5" title="A hook in the track's key, built from the chord draft">
          <input type="checkbox" disabled={!hasChords} checked={lead && hasChords} onChange={(e) => setLead(e.target.checked)} />Lead melody
        </label>
        <label className="flex items-center gap-1.5" title="A slower line under the lead that moves the opposite way">
          <input type="checkbox" disabled={!hasChords} checked={counter && hasChords} onChange={(e) => setCounter(e.target.checked)} />Counter-melody
        </label>
        <label className="flex items-center gap-1.5" title="One .mid with a named track per part (chords, bass, lead, kick)">
          <input type="checkbox" checked={combined} onChange={(e) => setCombined(e.target.checked)} />Combined multi-track file
        </label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={side} onChange={(e) => setSide(e.target.checked)} />Sidechain kick MIDI</label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" disabled={!hasChords} checked={chords && hasChords} onChange={(e) => setChords(e.target.checked)} />
          Chord file (from chord draft)
        </label>
        <div className="flex-1" />
        <button disabled={!stemsFor(track.track_id) || !a?.bpm || busyMelody} onClick={extract}
          title={stemsFor(track.track_id) ? 'Track the sung melody in the vocal stem and write it as MIDI' : 'Separate the stems first'}>
          {busyMelody ? 'Extracting…' : 'Extract vocal melody'}
        </button>
        <button className="primary" onClick={go}>Generate .mid</button>
      </div>
      {needsChords && !hasChords && <div className="text-[12px] text-hot">Lead and combined files need a chord draft: analyze the track or type chords above.</div>}
      {files.length > 0 && (
        <div className="text-[12px] space-y-0.5">
          {files.map((p) => (
            <div key={p} className="flex gap-2 items-center">
              <span className="truncate flex-1 font-mono text-sub cursor-grab" draggable title="Drag into FL Studio"
                onDragStart={(e) => { e.preventDefault(); window.tvr.startDrag(p) }}>⠿ {p.split('/').pop()}</span>
              <MidiPreview path={p} onError={setError} />
              <button className="!py-0" aria-label={`Edit ${p.split('/').pop()}`} onClick={() => setEditing(p)}>Edit</button>
              <button className="!py-0" onClick={() => window.tvr.reveal(p)}>Reveal</button>
            </div>
          ))}
          <FlButton files={files.map((p) => ({ src: p, name: p.split('/').pop() ?? p }))} />
        </div>
      )}
      {editing && (
        <PianoRoll path={editing} projectId={track.project_id} onError={setError} onClose={() => setEditing(null)}
          onSaved={(p) => setSaved((l) => (l.includes(p) ? l : [...l, p]))} />
      )}
    </div>
  )
}
