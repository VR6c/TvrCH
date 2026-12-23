/** Minimal Standard MIDI File reader (format 0/1) for the in-app preview. */
export interface MidiNote { start: number; dur: number; pitch: number; vel: number; channel: number } // start/dur in beats
export interface ParsedMidi { ppqn: number; bpm: number; beats: number; notes: MidiNote[] }

export function parseMidi(buf: ArrayBuffer): ParsedMidi {
  const v = new DataView(buf)
  const u8 = new Uint8Array(buf)
  const tag = (o: number): string => String.fromCharCode(...u8.slice(o, o + 4))
  if (u8.length < 14 || tag(0) !== 'MThd') throw new Error('not a MIDI file')
  const ntrks = v.getUint16(10)
  const division = v.getUint16(12)
  if (division & 0x8000) throw new Error('SMPTE timing is not supported')
  const ppqn = division
  let bpm = 120
  const notes: MidiNote[] = []
  let off = 8 + v.getUint32(4)
  for (let t = 0; t < ntrks && off + 8 <= u8.length; t++) {
    if (tag(off) !== 'MTrk') throw new Error('corrupt MIDI track')
    const len = v.getUint32(off + 4)
    const end = Math.min(off + 8 + len, u8.length)
    let p = off + 8, tick = 0, running = 0
    const open = new Map<number, { tick: number; vel: number }>()
    const vlq = (): number => { let n = 0, b; do { b = u8[p++]; n = (n << 7) | (b & 0x7f) } while (b & 0x80 && p < end); return n }
    while (p < end) {
      tick += vlq()
      let status = u8[p]
      if (status < 0x80) status = running
      else p++
      if (status === 0xff) {
        const type = u8[p++]
        const n = vlq()
        if (type === 0x51 && n === 3 && t === 0 && tick === 0) bpm = 60_000_000 / ((u8[p] << 16) | (u8[p + 1] << 8) | u8[p + 2])
        p += n
      } else if (status === 0xf0 || status === 0xf7) {
        p += vlq()
      } else {
        running = status
        const kind = status & 0xf0, ch = status & 0x0f
        const two = kind !== 0xc0 && kind !== 0xd0
        const a = u8[p++], b = two ? u8[p++] : 0
        const key = ch * 128 + a
        if (kind === 0x90 && b > 0) open.set(key, { tick, vel: b })
        else if (kind === 0x80 || (kind === 0x90 && b === 0)) {
          const on = open.get(key)
          if (on) { notes.push({ start: on.tick / ppqn, dur: Math.max(1, tick - on.tick) / ppqn, pitch: a, vel: on.vel, channel: ch }); open.delete(key) }
        }
      }
    }
    off = end
  }
  notes.sort((x, y) => x.start - y.start || x.pitch - y.pitch)
  const beats = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0)
  return { ppqn, bpm: Math.round(bpm * 100) / 100, beats, notes }
}
