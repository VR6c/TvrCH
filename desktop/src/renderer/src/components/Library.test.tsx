// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCompat, makeJob, makeTrack } from '../testUtils'
import type { Job, Track } from '../types'

const h = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  api: { compatibleWith: vi.fn(), scan: vi.fn(), analyze: vi.fn(), separate: vi.fn() }
}))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api }))

import { Library } from './Library'

const tracks = [
  makeTrack('a', 'Alpha', { bpm: 140, key: 'Em', camelot: '9A' }),
  makeTrack('b', 'Bravo', { bpm: 128, key: 'C', camelot: '8B' }),
  makeTrack('c', 'Charlie', { bpm: 142, key: 'G', camelot: '9B' })
]

function setup(over: { tracks?: Track[]; jobs?: Job[]; selectedId?: string | null } = {}) {
  const spies = { select: vi.fn(), addJob: vi.fn(), setError: vi.fn(), ingestPaths: vi.fn() }
  h.store = {
    tracks, jobs: [], selectedId: null, stemsFor: () => null, ...spies, ...over
  }
  render(<Library />)
  return { user: userEvent.setup(), ...spies }
}
const titles = (): string[] => screen.queryAllByText(/^(Alpha|Bravo|Charlie)$/).map((e) => e.textContent ?? '')

beforeEach(() => {
  ;(window as unknown as { tvr: unknown }).tvr = { openAudio: vi.fn(), openFolder: vi.fn(), pathForFile: vi.fn() }
})
afterEach(cleanup)

describe('Library filtering', () => {
  it('searches by title and key', async () => {
    const { user } = setup()
    await user.type(screen.getByLabelText('Search library'), 'brav')
    expect(titles()).toEqual(['Bravo'])
    await user.clear(screen.getByLabelText('Search library'))
    await user.type(screen.getByLabelText('Search library'), '9b')
    expect(titles()).toEqual(['Charlie'])
  })

  it('filters by BPM range and shows an empty state', async () => {
    const { user } = setup()
    await user.type(screen.getByLabelText('Minimum BPM'), '135')
    expect(titles().sort()).toEqual(['Alpha', 'Charlie'])
    await user.type(screen.getByLabelText('Maximum BPM'), '141')
    expect(titles()).toEqual(['Alpha'])
    await user.clear(screen.getByLabelText('Minimum BPM'))
    await user.type(screen.getByLabelText('Minimum BPM'), '200')
    expect(screen.getByText('No tracks match the filters')).toBeTruthy()
  })

  it('sorts by BPM', async () => {
    const { user } = setup()
    await user.click(screen.getByLabelText('Sort library'))
    await user.click(screen.getByRole('option', { name: 'BPM' }))
    expect(titles()).toEqual(['Bravo', 'Alpha', 'Charlie'])
  })

  it('clicking a track selects it', async () => {
    const { user, select } = setup()
    await user.click(screen.getByText('Bravo'))
    expect(select).toHaveBeenCalledWith('b')
  })
})

describe('Fits selected', () => {
  it('is disabled until an analyzed track is selected', () => {
    setup()
    expect((screen.getByLabelText('Fits selected') as HTMLInputElement).disabled).toBe(true)
  })

  it('shows only server-matched tracks, best first, with a fit badge', async () => {
    h.api.compatibleWith.mockResolvedValue([
      { ...tracks[1], compat: makeCompat({ score: 0.7 }) },
      { ...tracks[2], compat: makeCompat({ score: 0.95 }) }
    ])
    const { user } = setup({ selectedId: 'a' })
    await user.click(screen.getByLabelText('Fits selected'))
    await waitFor(() => expect(titles()).toEqual(['Charlie', 'Bravo']))
    expect(h.api.compatibleWith).toHaveBeenCalledWith('a')
    expect(screen.getByText('95% fit')).toBeTruthy()
    expect(screen.getByText('70% fit')).toBeTruthy()
  })

  it('says so when nothing fits, and reports API errors', async () => {
    h.api.compatibleWith.mockResolvedValue([])
    const { user } = setup({ selectedId: 'a' })
    await user.click(screen.getByLabelText('Fits selected'))
    await waitFor(() => expect(screen.getByText('Nothing fits the selected track')).toBeTruthy())
  })

  it('surfaces a failed lookup through the error banner', async () => {
    h.api.compatibleWith.mockRejectedValue(new Error('boom'))
    const { user, setError } = setup({ selectedId: 'a' })
    await user.click(screen.getByLabelText('Fits selected'))
    await waitFor(() => expect(setError).toHaveBeenCalledWith('boom'))
  })
})

describe('Scan folder', () => {
  it('scans the chosen folder and tracks the job', async () => {
    const job = makeJob({ job_id: 's1', type: 'scan' })
    h.api.scan.mockResolvedValue(job)
    const { user, addJob } = setup()
    vi.mocked(window.tvr.openFolder).mockResolvedValue('/Music/crate')
    await user.click(screen.getByText('Scan folder'))
    await waitFor(() => expect(addJob).toHaveBeenCalledWith(job))
    expect(h.api.scan).toHaveBeenCalledWith('/Music/crate')
  })

  it('does nothing when the folder dialog is canceled', async () => {
    const { user } = setup()
    vi.mocked(window.tvr.openFolder).mockResolvedValue(null)
    await user.click(screen.getByText('Scan folder'))
    expect(h.api.scan).not.toHaveBeenCalled()
  })

  it('shows progress while scanning and the summary afterwards', () => {
    cleanup()
    setup({ jobs: [makeJob({ type: 'scan', status: 'running', progress: 0.4, message: 'song.mp3: analyzing' })] })
    expect(screen.getByText('Scanning… 40%')).toBeTruthy()
    expect((screen.getByText(/Scanning/) as HTMLButtonElement).disabled).toBe(true)
    cleanup()
    setup({ jobs: [makeJob({ type: 'scan', status: 'completed', message: 'indexed 3, already known 5, moved 1' })] })
    expect(screen.getByText(/Last scan: indexed 3, already known 5, moved 1/)).toBeTruthy()
  })
})

describe('Process all', () => {
  it('queues analysis and separation for tracks missing them, skipping work in flight', async () => {
    h.api.analyze.mockResolvedValue(makeJob())
    h.api.separate.mockResolvedValue(makeJob())
    const ts = [makeTrack('a', 'Alpha', { bpm: null }), makeTrack('b', 'Bravo', {})]
    const { user } = setup({
      tracks: ts, jobs: [makeJob({ type: 'separate', status: 'running', track_id: 'b' })]
    })
    // a: needs analyze + separate; b: has analysis, separation already running
    await user.click(screen.getByText(/Process all \(2 jobs\)/))
    expect(h.api.analyze).toHaveBeenCalledWith('a')
    expect(h.api.separate).toHaveBeenCalledWith('a')
    expect(h.api.separate).not.toHaveBeenCalledWith('b')
  })
})
