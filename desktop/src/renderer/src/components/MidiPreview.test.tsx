// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hexToBuffer, MIDI_FIXTURES } from '../midiFixtures'

const h = vi.hoisted(() => ({ playMidi: vi.fn(), stop: vi.fn() }))
vi.mock('../api', () => ({ fileUrl: (p: string) => `http://x/files?path=${p}` }))
vi.mock('../midiSynth', async (orig) => ({ ...(await orig<typeof import('../midiSynth')>()), playMidi: h.playMidi }))

import { MidiPreview } from './MidiPreview'

beforeEach(() => {
  h.stop.mockReset()
  h.playMidi.mockReset().mockResolvedValue({ stop: h.stop })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => hexToBuffer(MIDI_FIXTURES['x_bass_drop_anchor_em.mid']) }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('MidiPreview', () => {
  it('loads, parses and plays with the right voice, tempo and loop setting', async () => {
    const user = userEvent.setup()
    render(<MidiPreview path="/p/midi/x_bass_drop_anchor_em.mid" onError={vi.fn()} />)
    await user.click(screen.getByLabelText(/Preview x_bass/))
    await waitFor(() => expect(h.playMidi).toHaveBeenCalled())
    const [midi, voice, bpm, loop] = h.playMidi.mock.calls[0]
    expect(midi.notes.length).toBeGreaterThan(2)
    expect([voice, bpm, loop]).toEqual(['bass', 140, true])
    expect(await screen.findByLabelText(/Stop x_bass/)).toBeTruthy()
  })

  it('stops playback, and on unmount', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<MidiPreview path="/p/x_bass.mid" onError={vi.fn()} />)
    await user.click(screen.getByLabelText(/Preview/))
    await user.click(await screen.findByLabelText(/Stop/))
    expect(h.stop).toHaveBeenCalledTimes(1)
    await user.click(screen.getByLabelText(/Preview/))
    unmount()
    expect(h.stop).toHaveBeenCalledTimes(2)
  })

  it('honours the loop checkbox', async () => {
    const user = userEvent.setup()
    render(<MidiPreview path="/p/x_chords.mid" onError={vi.fn()} />)
    await user.click(screen.getByLabelText('loop'))
    await user.click(screen.getByLabelText(/Preview/))
    await waitFor(() => expect(h.playMidi).toHaveBeenCalled())
    expect(h.playMidi.mock.calls[0][3]).toBe(false)
  })

  it('reports a file that cannot be loaded or parsed', async () => {
    const user = userEvent.setup()
    const onError = vi.fn()
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 404 } as Response)
    render(<MidiPreview path="/p/missing.mid" onError={onError} />)
    await user.click(screen.getByLabelText(/Preview/))
    await waitFor(() => expect(onError).toHaveBeenCalledWith('404: could not load missing.mid'))
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, arrayBuffer: async () => new ArrayBuffer(20) } as Response)
    await user.click(screen.getByLabelText(/Preview/))
    await waitFor(() => expect(onError).toHaveBeenLastCalledWith('not a MIDI file'))
    expect(h.playMidi).not.toHaveBeenCalled()
  })
})
