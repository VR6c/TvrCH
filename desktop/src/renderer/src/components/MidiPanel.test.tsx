// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chooseOption, makeJob, makeTrack } from '../testUtils'
import type { Job, Track } from '../types'

const h = vi.hoisted(() => ({ store: {} as Record<string, unknown>, api: { midi: vi.fn(), melody: vi.fn(), bassPresets: vi.fn(), mashupShift: vi.fn() } }))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api }))
vi.mock('./FlButton', () => ({ FlButton: () => null }))
vi.mock('./PianoRoll', () => ({ PianoRoll: (p: { path: string; projectId: string; onSaved(path: string): void; onClose(): void }) => <div role="dialog">roll:{p.path.split('/').pop()}:{p.projectId}<button onClick={() => p.onSaved('/p/midi/edited_1.mid')}>save-roll</button><button onClick={p.onClose}>close-roll</button></div> }))
vi.mock('./MidiPreview', () => ({ MidiPreview: ({ path }: { path: string }) => <span>preview:{path.split('/').pop()}</span> }))

import { MidiPanel } from './MidiPanel'

const withChords = (): Track => {
  const t = makeTrack('t1', 'Alpha Song')
  t.analysis!.chords = [{ bar: 1, beats: 4, symbol: 'Em' }, { bar: 2, beats: 4, symbol: 'C' }]
  return t
}
const spies = { addJob: vi.fn(), setError: vi.fn() }
function setup(track: Track, opts: { jobs?: Job[]; stems?: boolean } = {}) {
  h.store = { jobs: opts.jobs ?? [], stemsFor: () => (opts.stems ? ['a', 'b', 'c', 'd'] : null), ...spies }
  render(<MidiPanel track={track} />)
  return userEvent.setup()
}
const spec = () => h.api.midi.mock.calls[0][0].spec

beforeEach(() => {
  Object.values(spies).forEach((s) => s.mockReset())
  h.api.midi.mockReset().mockResolvedValue(makeJob({ type: 'midi' }))
  h.api.melody.mockReset().mockResolvedValue(makeJob({ type: 'melody' }))
  h.api.bassPresets.mockReset().mockResolvedValue([
    { name: 'classic_donk', label: 'Classic donk', desc: 'Off-beat hits', steps: [[2, 1, 0, 110], [6, 1, 0, 110]], legacy: null },
    { name: 'gallop', label: 'Gallop', desc: 'Long-short-short', steps: [[0, 2, 0, 110], [3, 1, 0, 95]], legacy: null }
  ])
  h.api.mashupShift.mockReset().mockResolvedValue([])
  ;(window as unknown as { tvr: unknown }).tvr = { startDrag: vi.fn(), reveal: vi.fn() }
})
afterEach(cleanup)

describe('chord options', () => {
  it('sends the defaults unchanged', async () => {
    const user = setup(withChords())
    await user.click(screen.getByText('Generate .mid'))
    expect(spec()).toMatchObject({ outputs: ['chords', 'bass'], voicing: 'close', chord_style: 'block', arp_rate: 0.25, lead_style: 'pluck', seed: 1 })
  })

  it('sends voicing, arpeggio pattern and speed', async () => {
    const user = setup(withChords())
    expect((screen.getByLabelText('Arp speed') as HTMLButtonElement).disabled).toBe(true) // block chords have no speed
    await chooseOption(user, 'Chord voicing', 'power')
    await chooseOption(user, 'Chord pattern', 'arp_updown')
    await chooseOption(user, 'Arp speed', '0.5')
    await user.click(screen.getByText('Generate .mid'))
    expect(spec()).toMatchObject({ voicing: 'power', chord_style: 'arp_updown', arp_rate: 0.5 })
  })
})

describe('lead and combined file', () => {
  it('adds lead and combined outputs with style and seed', async () => {
    const user = setup(withChords())
    expect((screen.getByLabelText('Lead style') as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByLabelText('Lead melody'))
    await chooseOption(user, 'Lead style', 'sustained')
    const seed = screen.getByLabelText('Lead seed')
    await user.clear(seed); await user.type(seed, '7')
    await user.click(screen.getByLabelText(/Combined multi-track/))
    await user.click(screen.getByText('Generate .mid'))
    expect(spec()).toMatchObject({ outputs: ['chords', 'bass', 'lead', 'combined'], lead_style: 'sustained', seed: 7 })
  })

  it('never lets the seed drop below 1', async () => {
    const user = setup(withChords())
    await user.click(screen.getByLabelText('Lead melody'))
    const seed = screen.getByLabelText('Lead seed')
    await user.clear(seed); await user.type(seed, '0')
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().seed).toBe(1)
  })

  it('needs a chord draft for the lead, and says so for the combined file', async () => {
    const user = setup(makeTrack('t1', 'Alpha Song'))
    expect((screen.getByLabelText('Lead melody') as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByText(/need a chord draft/)).toBeNull()
    await user.click(screen.getByLabelText(/Combined multi-track/))
    expect(screen.getByText(/need a chord draft/)).toBeTruthy()
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().outputs).toEqual(['bass', 'combined'])
  })
})

describe('melody extraction', () => {
  it('needs stems and a tempo', () => {
    setup(withChords(), { stems: false })
    const b = screen.getByText('Extract vocal melody') as HTMLButtonElement
    expect(b.disabled).toBe(true)
    expect(b.title).toBe('Separate the stems first')
    cleanup()
    setup(makeTrack('t1', 'Alpha', { bpm: null }), { stems: true })
    expect((screen.getByText('Extract vocal melody') as HTMLButtonElement).disabled).toBe(true)
  })

  it('starts the job for this track', async () => {
    const user = setup(withChords(), { stems: true })
    await user.click(screen.getByText('Extract vocal melody'))
    expect(h.api.melody).toHaveBeenCalledWith('t1')
    await waitFor(() => expect(spies.addJob).toHaveBeenCalled())
  })

  it('shows progress while running and reports a failed request', async () => {
    h.api.melody.mockRejectedValue(new Error('409: bpm'))
    const user = setup(withChords(), { stems: true })
    await user.click(screen.getByText('Extract vocal melody'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('409: bpm'))
    cleanup()
    setup(withChords(), { stems: true, jobs: [makeJob({ type: 'melody', status: 'running', track_id: 't1' })] })
    expect((screen.getByText('Extracting…') as HTMLButtonElement).disabled).toBe(true)
  })

  it('lists MIDI and melody files together, each with a preview, newest of each kind only', () => {
    setup(withChords(), {
      jobs: [
        makeJob({ job_id: 'm2', type: 'midi', status: 'completed', track_id: 't1', artifacts: ['/p/midi/a_chords.mid', '/p/midi/a_bass.mid'] }),
        makeJob({ job_id: 'm1', type: 'midi', status: 'completed', track_id: 't1', artifacts: ['/p/midi/old.mid'] }),
        makeJob({ job_id: 'y', type: 'melody', status: 'completed', track_id: 't1', artifacts: ['/p/midi/a_melody.mid'] }),
        makeJob({ job_id: 'z', type: 'melody', status: 'completed', track_id: 'other', artifacts: ['/p/midi/other_melody.mid'] })
      ]
    })
    expect(screen.getAllByText(/^preview:/).map((e) => e.textContent)).toEqual(['preview:a_chords.mid', 'preview:a_bass.mid', 'preview:a_melody.mid'])
  })
})


describe('bass shape presets', () => {
  it('lists the library, describes the pick, draws its pattern and sends it', async () => {
    const user = setup(withChords())
    await user.click(await screen.findByLabelText('Bass shape'))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Use the bass mode above', 'Classic donk', 'Gallop'])
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Long-short-short')).toBeNull()
    await chooseOption(user, 'Bass shape', 'gallop')
    expect(screen.getByText('Long-short-short')).toBeTruthy()
    const pattern = screen.getByRole('img', { name: 'Pattern: Gallop' })
    expect(pattern.children).toHaveLength(16)
    expect(Array.from(pattern.children).map((c, i) => (c.className.includes('bg-accent') ? i : -1)).filter((i) => i >= 0)).toEqual([0, 1, 3])
    expect((screen.getByLabelText('Bass mode') as HTMLButtonElement).disabled).toBe(true)   // the mode is superseded
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().bass_preset).toBe('gallop')
  })
  it('sends no preset by default, and tolerates the library failing to load', async () => {
    const user = setup(withChords())
    await screen.findByLabelText('Bass shape')
    await user.click(screen.getByText('Generate .mid'))
    expect(spec()).not.toHaveProperty('bass_preset')
    cleanup(); h.api.midi.mockClear()
    h.api.bassPresets.mockRejectedValue(new Error('offline'))
    const user2 = setup(withChords())
    await user2.click(screen.getByText('Generate .mid'))
    expect(screen.queryByLabelText('Bass shape')).toBeNull()
    expect(spec().bass_preset).toBeUndefined()
  })
})

describe('transpose and tempo map', () => {
  it('sends the transpose, clamped to two octaves, defaulting to zero', async () => {
    const user = setup(withChords())
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().transpose).toBe(0)
    h.api.midi.mockClear()
    const box = screen.getByLabelText('Transpose semitones')
    await user.clear(box); await user.type(box, '-3')
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().transpose).toBe(-3)
    h.api.midi.mockClear()
    await user.clear(box); await user.type(box, '99')
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().transpose).toBe(24)
    h.api.midi.mockClear()
    await user.clear(box)
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().transpose).toBe(0)
  })

  it('offers to match the pitch shift this track has in saved mashups', async () => {
    h.api.mashupShift.mockResolvedValue([
      { with_track: 'b', with_title: 'Bravo', shift_semitones: 2, saved_at: 2 },
      { with_track: 'c', with_title: null, shift_semitones: 0, saved_at: 1 },
      { with_track: 'd', with_title: 'Delta', shift_semitones: -1, saved_at: 0 }
    ])
    const user = setup(withChords())
    expect(h.api.mashupShift).toHaveBeenCalledWith('t1')
    expect(screen.queryByText(/with another track/)).toBeNull()         // a zero shift is not worth offering
    await user.click(await screen.findByText('Match mashup with Bravo (+2)'))
    expect((screen.getByLabelText('Transpose semitones') as HTMLInputElement).value).toBe('2')
    await user.click(screen.getByText('Match mashup with Delta (-1)'))
    expect((screen.getByLabelText('Transpose semitones') as HTMLInputElement).value).toBe('-1')
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().transpose).toBe(-1)
  })

  it("can write the track's tempo changes into the file", async () => {
    const user = setup(withChords())
    await user.click(screen.getByText('Generate .mid'))
    expect(h.api.midi.mock.calls[0][0].use_track_tempo_map).toBe(false)
    h.api.midi.mockClear()
    await user.click(screen.getByLabelText(/Follow the track's tempo changes/))
    await user.click(screen.getByText('Generate .mid'))
    expect(h.api.midi.mock.calls[0][0].use_track_tempo_map).toBe(true)
  })
})

describe('counter-melody', () => {
  it('adds the counter output after the lead, and needs chords', async () => {
    const user = setup(withChords())
    await user.click(screen.getByLabelText('Lead melody'))
    await user.click(screen.getByLabelText('Counter-melody'))
    await user.click(screen.getByLabelText(/Combined multi-track/))
    await user.click(screen.getByText('Generate .mid'))
    expect(spec().outputs).toEqual(['chords', 'bass', 'lead', 'counter', 'combined'])
    cleanup()
    setup(makeTrack('t1', 'Alpha Song'))
    expect((screen.getByLabelText('Counter-melody') as HTMLInputElement).disabled).toBe(true)
  })
})

describe('editing a generated file', () => {
  const finished = [makeJob({ type: 'midi', status: 'completed', track_id: 't1', artifacts: ['/p/midi/a_chords.mid'] })]
  it('opens the piano roll on the file with the track project, and lists a saved edit', async () => {
    const user = setup(withChords(), { jobs: finished })
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(screen.getByLabelText('Edit a_chords.mid'))
    expect(screen.getByRole('dialog').textContent).toContain('roll:a_chords.mid:default')
    await user.click(screen.getByText('save-roll'))
    expect(screen.getByText('preview:edited_1.mid')).toBeTruthy()        // the edited copy joins the list with its own preview
    await user.click(screen.getByText('close-roll'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('preview:edited_1.mid')).toBeTruthy()
    expect(screen.getByLabelText('Edit edited_1.mid')).toBeTruthy()
  })
  it('does not list the same saved file twice', async () => {
    const user = setup(withChords(), { jobs: finished })
    await user.click(screen.getByLabelText('Edit a_chords.mid'))
    await user.click(screen.getByText('save-roll')); await user.click(screen.getByText('save-roll'))
    expect(screen.getAllByText('preview:edited_1.mid')).toHaveLength(1)
  })
})
