import { Output } from '@julusian/midi'
import { PPQN, clampBpm, songPosition, sppBytes, tickIntervalMs } from './clock'

const CLOCK = 0xf8, START = 0xfa, CONTINUE = 0xfb, STOP = 0xfc
export const VIRTUAL_NAME = 'TVR Mashup Sync'

export interface Transport { action: 'play' | 'stop' | 'seek'; posSec: number; bpm: number; downbeatSec: number }

let out: Output | null = null
let portName: string | null = null
let running = false
let bpm = 120
let nextTick = 0
let timer: NodeJS.Timeout | null = null

const now = (): number => Number(process.hrtime.bigint()) / 1e6 // ms

export function listPorts(): string[] {
  const o = new Output()
  const names = Array.from({ length: o.getPortCount() }, (_, i) => o.getPortName(i))
  o.closePort()
  return names
}

/** Open an existing port by name, or create a virtual one (macOS/Linux only). */
export function open(name: string | null): { ok: true; name: string } | { ok: false; error: string } {
  close()
  const o = new Output()
  try {
    if (name) {
      const i = listPorts().indexOf(name)
      if (i < 0) { o.closePort(); return { ok: false, error: `MIDI port "${name}" not found` } }
      o.openPort(i)
      portName = name
    } else {
      if (process.platform === 'win32') {
        o.closePort()
        return { ok: false, error: 'Windows has no virtual MIDI ports. Create one with loopMIDI, then pick it from the list.' }
      }
      o.openVirtualPort(VIRTUAL_NAME)
      portName = VIRTUAL_NAME
    }
  } catch (e) {
    o.closePort()
    portName = null
    return { ok: false, error: String((e as Error).message) }
  }
  out = o
  return { ok: true, name: portName }
}

export function close(): void {
  halt()
  out?.closePort()
  out = null
  portName = null
}

export const status = (): { open: boolean; name: string | null; running: boolean } =>
  ({ open: !!out, name: portName, running })

function send(msg: number[]): void {
  try { out?.sendMessage(msg) } catch { /* port went away */ }
}

// Drift-corrected clock: ticks are scheduled on an absolute timeline, and every tick that is due
// is sent on each wake-up, so a late timer never slows the tempo down.
function pump(): void {
  if (!running) return
  const t = now()
  const interval = tickIntervalMs(bpm)
  while (nextTick <= t) {
    send([CLOCK])
    nextTick += interval
  }
  timer = setTimeout(pump, Math.max(0, Math.min(2, nextTick - now() - 0.5)))
}

function halt(): void {
  if (timer) clearTimeout(timer)
  timer = null
  if (running) send([STOP])
  running = false
}

export function transport(t: Transport): void {
  if (!out) return
  bpm = clampBpm(t.bpm, bpm)
  if (t.action === 'stop') { halt(); return }
  const pos = songPosition(t.posSec, t.downbeatSec, bpm)
  if (t.action === 'seek' && !running) { send(sppBytes(pos)); return }
  if (running) halt()
  if (pos === 0) send([START])
  else { send(sppBytes(pos)); send([CONTINUE]) }
  running = true
  nextTick = now()
  pump()
}

/** Tempo change while playing (e.g. BPM override); takes effect on the next tick. */
export function setBpm(b: number): void {
  bpm = clampBpm(b, bpm)
}
