import { useEffect, useRef, useState } from 'react'
import { fileUrl } from '../api'
import { parseMidi, type ParsedMidi } from '../midi'
import { playMidi, voiceFor, type Playback } from '../midiSynth'

const LABEL: Record<string, string> = { kick: 'kick', bass: 'bass synth', chords: 'chord synth' }

/** Play / stop / loop a generated .mid with a built-in synth, before it ever reaches the DAW. */
export function MidiPreview({ path, onError }: { path: string; onError: (m: string) => void }): JSX.Element {
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(true)
  const midi = useRef<ParsedMidi | null>(null)
  const pb = useRef<Playback | null>(null)

  useEffect(() => () => pb.current?.stop(), [])
  useEffect(() => { midi.current = null }, [path])

  const stop = (): void => { pb.current?.stop(); pb.current = null; setPlaying(false) }
  const play = async (): Promise<void> => {
    try {
      if (!midi.current) {
        const res = await fetch(fileUrl(path))
        if (!res.ok) throw new Error(`${res.status}: could not load ${path.split('/').pop()}`)
        midi.current = parseMidi(await res.arrayBuffer())
      }
      if (!midi.current.notes.length) throw new Error('this file has no notes to play')
      const voice = voiceFor(path, midi.current.notes)
      pb.current = await playMidi(midi.current, voice, midi.current.bpm, loop, () => { pb.current = null; setPlaying(false) })
      setPlaying(true)
    } catch (e) {
      setPlaying(false)
      onError((e as Error).message)
    }
  }
  const name = path.split('/').pop() ?? path
  return (
    <span className="inline-flex items-center gap-1.5">
      <button className="!py-0 !px-2" aria-pressed={playing} aria-label={`${playing ? 'Stop' : 'Preview'} ${name}`}
        title={`Preview with a built-in ${LABEL[/bass/i.test(name) ? 'bass' : /sidechain/i.test(name) ? 'kick' : 'chords']}`}
        onClick={() => (playing ? stop() : void play())}>{playing ? '■' : '▶'}</button>
      <label className="flex items-center gap-1 text-mute"><input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />loop</label>
    </span>
  )
}
