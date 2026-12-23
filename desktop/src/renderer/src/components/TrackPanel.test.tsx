// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTrack } from '../testUtils'
import type { Track } from '../types'

const h = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  api: { patchAnalysis: vi.fn(), snapDownbeat: vi.fn(), analyze: vi.fn(), separate: vi.fn() }
}))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api }))
// Heavy children are covered by their own tests; stub them to isolate the grid tools.
vi.mock('./Waveform', () => ({ Waveform: (p: { onSetDownbeat: (t: number) => void; onAddCue?: (t: number) => void; cues?: unknown[] }) => <><button onClick={() => p.onSetDownbeat(1.234)}>click-waveform</button><button onClick={() => p.onAddCue?.(12.345)}>add-cue</button><span>cues:{p.cues?.length}</span></> }))
vi.mock('./ChordRoll', () => ({ ChordRoll: () => null }))
vi.mock('./MidiPanel', () => ({ MidiPanel: () => null }))
vi.mock('./StemPlayer', () => ({ StemPlayer: () => null }))
vi.mock('./FlButton', () => ({ FlButton: () => null }))
vi.mock('./SyncPanel', () => ({ SyncPanel: () => null }))
vi.mock('./CleanupAB', () => ({ CleanupAB: () => null }))

import { TrackPanel } from './TrackPanel'

const refresh = vi.fn()
const setError = vi.fn()
function setup(track: Track) {
  h.store = { refresh, addJob: vi.fn(), setError, stemsFor: () => null, jobs: [] }
  render(<TrackPanel track={track} />)
  return userEvent.setup()
}

beforeEach(() => {
  refresh.mockReset().mockResolvedValue(undefined)
  setError.mockReset()
  h.api.patchAnalysis.mockReset().mockResolvedValue({})
  h.api.snapDownbeat.mockReset().mockResolvedValue({ snapped: true, downbeat_sec: 1.2, analysis: {} })
  ;(window as unknown as { tvr: unknown }).tvr = { sync: { setBpm: vi.fn(), transport: vi.fn() }, reveal: vi.fn() }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Tap tempo', () => {
  it('fills the override box from taps and applies it on Set', async () => {
    const now = vi.spyOn(performance, 'now')
    const user = userEvent.setup()
    setup(makeTrack('t', 'Alpha'))
    const tapBtn = screen.getByLabelText('Tap tempo')
    for (const ms of [0, 500, 1000, 1500]) { now.mockReturnValue(ms); await user.click(tapBtn) }
    expect((screen.getByPlaceholderText('override') as HTMLInputElement).value).toBe('120')
    expect(tapBtn.textContent).toBe('Tap · 4')
    await user.click(screen.getAllByText('Set')[0])
    expect(h.api.patchAnalysis).toHaveBeenCalledWith('t', { bpm_override: 120 })
  })
})

describe('Beat-grid health', () => {
  it('warns when the tempo wobbles', () => {
    setup(makeTrack('t', 'Alpha', { tempo_drift_pct: 6.2 }))
    expect(screen.getByRole('alert').textContent).toMatch(/wobbles by about 6.2%/)
  })
  it('stays quiet for a steady grid or unknown drift', () => {
    setup(makeTrack('t', 'Alpha', { tempo_drift_pct: 0.8 }))
    expect(screen.queryByRole('alert')).toBeNull()
    cleanup()
    setup(makeTrack('t', 'Alpha', { tempo_drift_pct: null }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('Downbeat snapping', () => {
  it('snaps a clicked downbeat to the transient by default', async () => {
    const user = setup(makeTrack('t', 'Alpha'))
    await user.click(screen.getByText('click-waveform'))
    await waitFor(() => expect(h.api.snapDownbeat).toHaveBeenCalledWith('t', 1.234))
    expect(h.api.patchAnalysis).not.toHaveBeenCalled()
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })
  it('sets the exact clicked time when snapping is off', async () => {
    const user = setup(makeTrack('t', 'Alpha'))
    await user.click(screen.getByLabelText(/Snap a clicked downbeat/))
    await user.click(screen.getByText('click-waveform'))
    expect(h.api.patchAnalysis).toHaveBeenCalledWith('t', { downbeat_override: 1.234 })
    expect(h.api.snapDownbeat).not.toHaveBeenCalled()
  })
  it('reports a failed snap', async () => {
    h.api.snapDownbeat.mockRejectedValue(new Error('404: track not found'))
    const user = setup(makeTrack('t', 'Alpha'))
    await user.click(screen.getByText('click-waveform'))
    await waitFor(() => expect(setError).toHaveBeenCalledWith('404: track not found'))
  })
})


describe('Cue points', () => {
  it('adds a numbered cue at the cursor, keeping existing ones', async () => {
    const user = setup(makeTrack('t', 'Alpha', { cues: [{ sec: 3, label: 'intro' }] }))
    await user.click(screen.getByText('add-cue'))
    expect(h.api.patchAnalysis).toHaveBeenCalledWith('t', { cues: [{ sec: 3, label: 'intro' }, { sec: 12.35, label: 'Cue 2' }] })
    await waitFor(() => expect(refresh).toHaveBeenCalled())
  })

  it('passes the track cues to the waveform and lists them for editing', () => {
    setup(makeTrack('t', 'Alpha', { cues: [{ sec: 3, label: 'intro' }, { sec: 9, label: 'drop' }] }))
    expect(screen.getByText('cues:2')).toBeTruthy()
    expect((screen.getByLabelText('Cue 2 label') as HTMLInputElement).value).toBe('drop')
  })

  it('saves a removed cue', async () => {
    const user = setup(makeTrack('t', 'Alpha', { cues: [{ sec: 3, label: 'intro' }, { sec: 9, label: 'drop' }] }))
    await user.click(screen.getByLabelText('Remove cue 1'))
    expect(h.api.patchAnalysis).toHaveBeenCalledWith('t', { cues: [{ sec: 9, label: 'drop' }] })
  })

  it('shows no cue list for a track without cues', () => {
    setup(makeTrack('t', 'Alpha'))
    expect(screen.queryByText(/Cue points ·/)).toBeNull()
  })
})
