import type { MidiNote, ParsedMidi } from './midi'

export type Voice = 'kick' | 'bass' | 'chords'

/** Pick a sound from the file name and content: drum channel -> kick, "bass" in the name -> bass, else chords. */
export function voiceFor(path: string, notes: MidiNote[]): Voice {
  if (notes.length && notes.every((n) => n.channel === 9)) return 'kick'
  return /bass/i.test(path) ? 'bass' : 'chords'
}

export interface ScheduledNote { at: number; dur: number; freq: number; gain: number }

/** Pure scheduling: seconds from the start of a pass for every note at the given tempo. */
export function schedule(midi: ParsedMidi, bpm: number): { notes: ScheduledNote[]; length: number } {
  const spb = 60 / bpm
  return {
    notes: midi.notes.map((n) => ({
      at: n.start * spb, dur: n.dur * spb, freq: 440 * 2 ** ((n.pitch - 69) / 12), gain: (n.vel / 127) ** 1.5
    })),
    length: Math.ceil(midi.beats / 4) * 4 * spb // whole bars so loops stay on the grid
  }
}

let ctx: AudioContext | null = null
const audio = (): AudioContext => (ctx ??= new AudioContext())

function voiceNote(c: AudioContext, out: AudioNode, voice: Voice, n: ScheduledNote, t0: number): void {
  const t = t0 + n.at
  const g = c.createGain()
  g.connect(out)
  const osc = c.createOscillator()
  if (voice === 'kick') {
    osc.type = 'sine'
    osc.frequency.setValueAtTime(150, t)
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.12)
    g.gain.setValueAtTime(0.9 * n.gain, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.28)
    osc.connect(g); osc.start(t); osc.stop(t + 0.3)
    return
  }
  const end = t + Math.max(n.dur, 0.05)
  if (voice === 'bass') {
    osc.type = 'sawtooth'
    osc.frequency.setValueAtTime(n.freq, t)
    const lp = c.createBiquadFilter()
    lp.type = 'lowpass'; lp.frequency.value = 420
    osc.connect(lp); lp.connect(g)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(0.55 * n.gain, t + 0.005)
  } else {
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(n.freq, t)
    osc.connect(g)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(0.14 * n.gain, t + 0.01)
  }
  g.gain.setValueAtTime(g.gain.value || 0.1, end)
  g.gain.exponentialRampToValueAtTime(0.0001, end + 0.06)
  osc.start(t); osc.stop(end + 0.08)
}

export interface Playback { stop(): void }

/** Play one file with a small built-in synth; optionally loop on bar boundaries. */
export async function playMidi(midi: ParsedMidi, voice: Voice, bpm: number, loop: boolean, onEnd: () => void): Promise<Playback> {
  const c = audio()
  if (c.state === 'suspended') await c.resume()
  const master = c.createGain()
  master.gain.value = 0.6
  master.connect(c.destination)
  const { notes, length } = schedule(midi, bpm)
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const pass = (t0: number): void => {
    notes.forEach((n) => voiceNote(c, master, voice, n, t0))
    const wait = Math.max(0, (t0 + length - c.currentTime) * 1000 - 120)
    timer = setTimeout(() => {
      if (stopped) return
      if (loop) pass(t0 + length)
      else { stopped = true; onEnd() }
    }, wait)
  }
  pass(c.currentTime + 0.05)
  return {
    stop(): void {
      if (stopped && !timer) return
      stopped = true
      clearTimeout(timer)
      master.gain.cancelScheduledValues(c.currentTime)
      master.gain.setTargetAtTime(0, c.currentTime, 0.02)
      setTimeout(() => master.disconnect(), 200)
    }
  }
}
