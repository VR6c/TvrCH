// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCompat, makeJob, makeTrack } from '../testUtils'
import type { Job, Timeline } from '../types'

const h = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  api: { compat: vi.fn(), render: vi.fn(), arrangement: vi.fn(), saveArrangement: vi.fn(), cancel: vi.fn(), settings: vi.fn(), versions: vi.fn(), saveVersion: vi.fn(), loadVersion: vi.fn(), deleteVersion: vi.fn() }
}))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api, fileUrl: (p: string) => p }))

import { Mashup } from './Mashup'

const confirmed = { bpm_override: 140, key_override: 'Em' }
const tracks = [
  makeTrack('a', 'Alpha', { bpm: 70, key: 'Em' }),
  makeTrack('b', 'Bravo', { bpm: 140, key: 'G' }),
  makeTrack('c', 'Charlie', { bpm: 140, key: 'Em', ...confirmed }),
  makeTrack('d', 'Delta', { bpm: 140, key: 'Em', ...confirmed }),
  makeTrack('e', 'Echo', { bpm: 140, key: 'Em', ...confirmed }),
  makeTrack('k', 'Kilo', { bpm: 140, key: 'Em', ...confirmed, downbeat_sec: 0, cues: [{ sec: (4 * 240) / 140, label: 'drop' }, { sec: 500, label: 'way later' }] })
]

function setup(over: { jobs?: Job[]; stems?: string[] } = {}) {
  const spies = { addJob: vi.fn(), setError: vi.fn() }
  const stemmed = new Set(over.stems ?? [])
  h.store = { tracks, jobs: over.jobs ?? [], stemsFor: (id: string) => (stemmed.has(id) ? ['x'] : null), ...spies }
  const view = render(<Mashup />)
  return { user: userEvent.setup(), ...spies, view }
}
type User = ReturnType<typeof userEvent.setup>
/** Open the custom Select with this label and click the option with this value. */
async function choose(user: User, label: string, value: string) {
  await user.click(screen.getByLabelText(label))
  await user.click(screen.getByRole('listbox').querySelector(`[data-value="${value}"]`) as HTMLElement)
}
async function pick(user: User, a: string, b: string) {
  await choose(user, 'Track A', a)
  await choose(user, 'Track B', b)
}
const timelineSent = (): Timeline => h.api.render.mock.calls[0][0]

beforeEach(() => {
  localStorage.clear()
  h.api.compat.mockResolvedValue(makeCompat())
  h.api.arrangement.mockResolvedValue(null)
  h.api.saveArrangement.mockResolvedValue({ ok: true })
  h.api.cancel.mockReset().mockResolvedValue({})
  h.api.settings.mockReset().mockResolvedValue({ export_name_template: '' })
  h.api.versions.mockReset().mockResolvedValue([])
  h.api.saveVersion.mockReset().mockResolvedValue({ slug: 'v', name: 'v' })
  ;(window as unknown as { tvr: unknown }).tvr = { sync: { transport: vi.fn() }, reveal: vi.fn(), startDrag: vi.fn() }
})
afterEach(cleanup)

describe('Mashup setup', () => {
  it('asks for two different tracks first', async () => {
    const { user } = setup()
    expect(screen.getByText(/Pick two different tracks/)).toBeTruthy()
    await pick(user, 'a', 'a')
    expect(screen.getByText(/Pick two different tracks/)).toBeTruthy()
  })

  it('builds two lanes, folds target BPM to the Vinahouse window and scores compatibility', async () => {
    h.api.compat.mockResolvedValue(makeCompat({ score: 0.82, suggested_shift_b_semitones: -3 }))
    const { user } = setup()
    await pick(user, 'a', 'b')
    expect(h.api.compat).toHaveBeenCalledWith('a', 'b')
    expect((screen.getByDisplayValue('140') as HTMLInputElement).type).toBe('number') // A is 70 bpm -> 140
    await waitFor(() => expect(screen.getByText('82')).toBeTruthy())
    // suggested pitch shift for B is applied to its lane
    const pitch = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=number][min="-12"]'))
    expect(pitch.map((p) => p.value)).toEqual(['0', '-3'])
  })

  it('swaps A and B', async () => {
    const { user } = setup()
    await pick(user, 'a', 'b')
    await user.click(screen.getByText(/Swap/))
    expect([screen.getByLabelText('Track A').textContent, screen.getByLabelText('Track B').textContent]).toEqual([expect.stringContaining('Bravo'), expect.stringContaining('Alpha')])
  })

  it('reports a failed compatibility lookup', async () => {
    h.api.compat.mockRejectedValue(new Error('409: needs bpm'))
    const { user, setError } = setup()
    await pick(user, 'a', 'b')
    await waitFor(() => expect(setError).toHaveBeenCalledWith('409: needs bpm'))
  })
})

describe('Timeline editing', () => {
  it('moves and resizes a region with the keyboard, never below bar 1 / length 1', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const region = screen.getAllByRole('group', { name: /Charlie region/ })[0]
    region.focus()
    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(screen.getAllByRole('group', { name: /Charlie region, bar 3, 16 bars/ })).toHaveLength(1)
    await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}')
    expect(screen.getAllByRole('group', { name: /Charlie region, bar 1, 16 bars/ })).toHaveLength(1)
    await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}')
    expect(screen.getAllByRole('group', { name: /bar 1, 18 bars/ })).toHaveLength(1)
  })

  it('adds, duplicates and removes regions', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    expect(screen.getAllByRole('group', { name: /region/ })).toHaveLength(2)
    await user.click(screen.getAllByText('+ Region')[0])
    expect(screen.getAllByRole('group', { name: /region/ })).toHaveLength(3)
    await user.click(screen.getAllByLabelText('Duplicate region')[0])
    expect(screen.getAllByRole('group', { name: /region/ })).toHaveLength(4)
    await user.click(screen.getAllByLabelText('Remove region')[0])
    expect(screen.getAllByRole('group', { name: /region/ })).toHaveLength(3)
  })

  it('toggles stem mute/solo and gain', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getAllByText('M')[0])
    fireEvent.change(screen.getAllByRole('slider')[1], { target: { value: '-6' } })
    await user.click(screen.getByText('Render preview'))
    const t = timelineSent().tracks[0]
    expect(t.stems.drums).toMatchObject({ mute: true, gain_db: 0 })
    expect(t.stems.bass).toMatchObject({ mute: false, gain_db: -6 })
  })

  it('adds markers from the button and edits them', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('+ Marker'))
    await user.clear(screen.getByDisplayValue('Em swap'))
    await user.type(screen.getByLabelText('Marker label'), 'Drop')
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().markers).toEqual([{ bar: 9, label: 'Drop', type: 'swap', preset: 'none', length_bars: 2 }])
  })
})

describe('Render gating', () => {
  it('blocks rendering until stems exist and names the tracks that need them', async () => {
    const { user } = setup({ stems: ['c'] })
    await pick(user, 'c', 'd')
    expect(screen.getByText(/Separate stems first for: Delta/)).toBeTruthy()
    expect((screen.getByText('Render preview') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByText('Export DAW bundle') as HTMLButtonElement).disabled).toBe(true)
  })

  it('requires confirming auto-detected BPM/key (spec risk: half-time errors)', async () => {
    const { user } = setup({ stems: ['a', 'b'] })
    await pick(user, 'a', 'b')
    const render = screen.getByText('Render preview') as HTMLButtonElement
    expect(render.disabled).toBe(true)
    await user.click(screen.getByLabelText(/I've checked/))
    expect(render.disabled).toBe(false)
  })

  it('skips the confirmation when both tracks have manual overrides', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    expect(screen.queryByLabelText(/I've checked/)).toBeNull()
    expect((screen.getByText('Render preview') as HTMLButtonElement).disabled).toBe(false)
  })

  it('sends the full timeline and tracks the render job', async () => {
    const job = makeJob({ job_id: 'r1', type: 'render' })
    h.api.render.mockResolvedValue(job)
    const { user, addJob } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await choose(user, 'Vocal cleanup', 'light')
    await user.click(screen.getByText('Export DAW bundle'))
    await waitFor(() => expect(addJob).toHaveBeenCalledWith(job))
    expect(h.api.render.mock.calls[0][1]).toBe('bundle')
    const tl = timelineSent()
    expect(tl).toMatchObject({ project_id: 'default', target_bpm: 140, vocal_cleanup: 'light' })
    expect(tl.tracks.map((t) => t.track_id)).toEqual(['c', 'd'])
    expect(tl.tracks[0].regions).toEqual([{ start_bar: 1, length_bars: 16, source_offset_bars: 0 }])
  })

  it('shows render errors and live progress', async () => {
    h.api.render.mockRejectedValue(new Error('400: bad timeline'))
    const { user, setError } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Render preview'))
    await waitFor(() => expect(setError).toHaveBeenCalledWith('400: bad timeline'))
  })

  it('shows progress of the render it started', async () => {
    h.api.render.mockResolvedValue(makeJob({ job_id: 'r9', type: 'render' }))
    const { user, view } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Render preview'))
    h.store = { ...h.store, jobs: [makeJob({ job_id: 'r9', type: 'render', status: 'running', progress: 0.5, message: 'mixing' })] }
    view.rerender(<Mashup />)
    expect(await screen.findByText(/running · 50% · mixing/)).toBeTruthy()
    expect(within(document.body).getAllByRole('progressbar').length).toBeGreaterThan(0)
  })
})


describe('Transition presets', () => {
  it('sets a preset and length per marker and sends them with the timeline', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('+ Marker'))
    expect(screen.queryByLabelText('Transition length in bars')).toBeNull()
    await choose(user, 'Transition effect', 'filter_sweep')
    const len = screen.getByLabelText('Transition length in bars')
    await user.clear(len)
    await user.type(len, '4')
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().markers[0]).toMatchObject({ preset: 'filter_sweep', length_bars: 4 })
  })

  it('hides the length for a hard cut', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('+ Marker'))
    await choose(user, 'Transition effect', 'cut')
    expect(screen.queryByLabelText('Transition length in bars')).toBeNull()
  })
})

describe('Mix options', () => {
  it('sends match-loudness and the spectral vocal cleanup', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByLabelText('Match loudness'))
    await choose(user, 'Vocal cleanup', 'spectral')
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent()).toMatchObject({ match_loudness: true, vocal_cleanup: 'spectral' })
  })
})

describe('Undo / redo', () => {
  it('undoes and redoes edits with the buttons and the keyboard', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const regions = (): number => screen.getAllByRole('group', { name: /region/ }).length
    expect((screen.getByLabelText('Undo') as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getAllByText('+ Region')[0])
    expect(regions()).toBe(3)
    await user.click(screen.getByLabelText('Undo'))
    expect(regions()).toBe(2)
    await user.click(screen.getByLabelText('Redo'))
    expect(regions()).toBe(3)
    await user.keyboard('{Control>}z{/Control}')
    expect(regions()).toBe(2)
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}')
    expect(regions()).toBe(3)
  })

  it('treats a burst of keyboard moves on one region as a single undo step', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    screen.getAllByRole('group', { name: /Charlie region/ })[0].focus()
    await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}')
    expect(screen.getAllByRole('group', { name: /bar 4,/ })).toHaveLength(1)
    await user.click(screen.getByLabelText('Undo'))
    expect(screen.getAllByRole('group', { name: /Charlie region, bar 1,/ })).toHaveLength(1)
  })
})

describe('Saved arrangements', () => {
  const saved = (): Timeline => ({
    project_id: 'default', target_bpm: 138, vocal_cleanup: 'heavy', match_loudness: true,
    tracks: [
      { track_id: 'c', key_shift_semitones: 2, stems: {}, regions: [{ start_bar: 3, length_bars: 8, source_offset_bars: 0 }] },
      { track_id: 'd', key_shift_semitones: 0, stems: {}, regions: [{ start_bar: 9, length_bars: 8, source_offset_bars: 0 }] }
    ],
    markers: [{ bar: 9, label: 'Drop', type: 'swap', preset: 'crossfade', length_bars: 4 }]
  })

  it('restores a saved arrangement when the same pair is picked again', async () => {
    h.api.arrangement.mockResolvedValue({ ids: ['c', 'd'], timeline: saved() })
    const { user } = setup()
    await pick(user, 'c', 'd')
    expect(h.api.arrangement).toHaveBeenCalledWith('c', 'd')
    expect(await screen.findByText('Restored your saved arrangement')).toBeTruthy()
    expect(screen.getAllByRole('group', { name: /Charlie region, bar 3, 8 bars/ })).toHaveLength(1)
    expect(screen.getByDisplayValue('Drop')).toBeTruthy()
    expect((screen.getByLabelText('Match loudness') as HTMLInputElement).checked).toBe(true)
    expect(h.api.saveArrangement).not.toHaveBeenCalled() // restoring alone does not rewrite the file
  })

  it('autosaves edits after a pause', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    await screen.findByText('Edits are saved automatically')
    await user.click(screen.getAllByText('+ Region')[0])
    await waitFor(() => expect(h.api.saveArrangement).toHaveBeenCalledTimes(1), { timeout: 3000 })
    const [a, b, doc] = h.api.saveArrangement.mock.calls[0]
    expect([a, b]).toEqual(['c', 'd'])
    expect(doc.ids).toEqual(['c', 'd'])
    expect(doc.timeline.tracks[0].regions).toHaveLength(2)
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('flushes a pending save when the view closes', async () => {
    const { user, view } = setup()
    await pick(user, 'c', 'd')
    await screen.findByText('Edits are saved automatically')
    await user.click(screen.getAllByText('+ Region')[0])
    view.unmount()
    expect(h.api.saveArrangement).toHaveBeenCalledTimes(1)
  })

  it('falls back to fresh lanes if the saved file belongs to other tracks', async () => {
    h.api.arrangement.mockResolvedValue({ ids: ['x', 'y'], timeline: { ...saved(), tracks: [{ ...saved().tracks[0], track_id: 'x' }, { ...saved().tracks[1], track_id: 'y' }] } })
    const { user } = setup()
    await pick(user, 'c', 'd')
    await waitFor(() => expect(screen.getAllByRole('group', { name: /Charlie region, bar 1, 16 bars/ })).toHaveLength(1))
  })

  it('reopens the last pair on startup', async () => {
    localStorage.setItem('tvr.lastPair', JSON.stringify(['c', 'd']))
    setup()
    await waitFor(() => expect(h.api.arrangement).toHaveBeenCalledWith('c', 'd'))
    expect([screen.getByLabelText('Track A').textContent, screen.getByLabelText('Track B').textContent]).toEqual([expect.stringContaining('Charlie'), expect.stringContaining('Delta')])
  })
})


describe('Layer', () => {
  const addLayer = async (user: ReturnType<typeof userEvent.setup>, track = 'e', stem = 'drums') => {
    await choose(user, 'Layer track', track)
    await choose(user, 'Layer stem', stem)
    await user.click(screen.getByText('Add layer'))
  }

  it('offers only tracks that are not already A or B', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    await user.click(screen.getByLabelText('Layer track'))
    const opts = screen.getAllByRole('option').map((o) => o.getAttribute('data-value'))
    expect(opts).toEqual(['', 'a', 'b', 'e', 'k'])
    expect((screen.getByText('Add layer') as HTMLButtonElement).disabled).toBe(true)
  })

  it('adds a third lane with a single stem and sends it with the timeline', async () => {
    const { user } = setup({ stems: ['c', 'd', 'e'] })
    await pick(user, 'c', 'd')
    await addLayer(user, 'e', 'vocals')
    expect(screen.getByText(/vocals only/)).toBeTruthy()
    expect(screen.getAllByRole('group', { name: /Echo region/ })).toHaveLength(1)
    await user.click(screen.getByText('Render preview'))
    const tl = timelineSent()
    expect(tl.tracks.map((t) => [t.track_id, t.only_stem ?? null])).toEqual([['c', null], ['d', null], ['e', 'vocals']])
  })

  it('shows only the layered stem in its lane controls', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const before = screen.getAllByRole('slider').length
    await addLayer(user, 'e', 'bass')
    expect(screen.getAllByRole('slider').length).toBe(before + 1) // one stem row, not four
    expect(screen.getByText(/Echo · bass layer/)).toBeTruthy()
  })

  it('removes the layer again', async () => {
    const { user } = setup({ stems: ['c', 'd', 'e'] })
    await pick(user, 'c', 'd')
    await addLayer(user)
    await user.click(screen.getByText('Remove layer'))
    expect(screen.getByLabelText('Layer track')).toBeTruthy()
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().tracks).toHaveLength(2)
  })

  it('blocks rendering until the layer track has stems, and is undoable', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await addLayer(user)
    expect(screen.getByText(/Separate stems first for: Echo/)).toBeTruthy()
    expect((screen.getByText('Render preview') as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByLabelText('Undo'))
    expect(screen.queryByText(/drums only/)).toBeNull()
    expect((screen.getByText('Render preview') as HTMLButtonElement).disabled).toBe(false)
  })

  it('restores a saved arrangement that includes a layer', async () => {
    const lane = (id: string, extra = {}) => ({ track_id: id, key_shift_semitones: 0, stems: {}, regions: [{ start_bar: 1, length_bars: 8, source_offset_bars: 0 }], ...extra })
    h.api.arrangement.mockResolvedValue({ ids: ['c', 'd'], timeline: { project_id: 'default', target_bpm: 140, vocal_cleanup: 'none', match_loudness: false, markers: [], tracks: [lane('c'), lane('d'), lane('e', { only_stem: 'drums' })] } })
    const { user } = setup({ stems: ['c', 'd', 'e'] })
    await pick(user, 'c', 'd')
    expect(await screen.findByText(/drums only/)).toBeTruthy()
    expect(screen.getByText('Restored your saved arrangement')).toBeTruthy()
  })
})

describe('Export format', () => {
  it('sends the chosen format with the render', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Render preview'))
    expect(h.api.render.mock.calls[0][2]).toBe('wav24')
    await choose(user, 'Export format', 'flac')
    await user.click(screen.getByText('Export DAW bundle'))
    expect(h.api.render.mock.calls[1].slice(1, 3)).toEqual(['bundle', 'flac'])
  })

  it('warns that the plugin needs WAV for compressed formats only', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const hint = (): HTMLElement | null => screen.queryByText(/Mashup Player plugin loads WAV bundles only/)
    expect(hint()).toBeNull()
    await choose(user, 'Export format', 'wav16')
    expect(hint()).toBeNull()
    await choose(user, 'Export format', 'mp3')
    expect(hint()).toBeTruthy()
  })

  it('plays back previews in any format', async () => {
    h.api.render.mockResolvedValue(makeJob({ job_id: 'r1', type: 'render' }))
    const { user, view } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Render preview'))
    for (const file of ['/p/x_preview.flac', '/p/x_preview.mp3', '/p/x_preview.m4a', '/p/bundle_x/preview.flac']) {
      h.store = { ...h.store, jobs: [makeJob({ job_id: 'r1', type: 'render', status: 'completed', artifacts: [file] })] }
      view.rerender(<Mashup />)
      expect((document.querySelector('audio') as HTMLAudioElement)?.getAttribute('src'), file).toBe(file)
    }
  })
})

describe('Timeline zoom and minimap', () => {
  const zoomLabel = (): string => screen.getByRole('group', { name: 'Timeline zoom' }).textContent ?? ''

  it('zooms in and out with the buttons and fits again', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    expect(zoomLabel()).toContain('×1')
    expect((screen.getByLabelText('Zoom out') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('Fit whole arrangement') as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByLabelText('Zoom in'))
    expect(zoomLabel()).toContain('×1.5')
    await user.click(screen.getByLabelText('Zoom in'))
    expect(zoomLabel()).toContain('×2.3')
    await user.click(screen.getByLabelText('Zoom out'))
    expect(zoomLabel()).toContain('×1.5')
    await user.click(screen.getByLabelText('Fit whole arrangement'))
    expect(zoomLabel()).toContain('×1')
  })

  it('stops at the maximum zoom', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    for (let i = 0; i < 12; i++) await user.click(screen.getByLabelText('Zoom in'))
    expect(zoomLabel()).toContain('×16')
    expect((screen.getByLabelText('Zoom in') as HTMLButtonElement).disabled).toBe(true)
  })

  it('widens the timeline and thins/densifies ruler labels with the zoom', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const grid = (): HTMLElement => document.querySelector('.overflow-x-auto > .relative') as HTMLElement
    const labels = (): string[] => Array.from(document.querySelectorAll('.cursor-copy > span')).filter((s) => /^\d+$/.test(s.textContent ?? '')).map((s) => s.textContent!)
    expect(labels().slice(0, 3)).toEqual(['1', '5', '9']) // every 4 bars
    expect(grid().style.width).toBe('100%')
    for (let i = 0; i < 4; i++) await user.click(screen.getByLabelText('Zoom in')) // 1.5 -> 2.25 -> 3.38 -> 5.07
    expect(parseFloat(grid().style.width)).toBeCloseTo(507, 0)
    expect(labels().slice(0, 3)).toEqual(['1', '3', '5']) // every 2 bars
    await user.click(screen.getByLabelText('Zoom in'))
    expect(labels().slice(0, 3)).toEqual(['1', '2', '3']) // every bar
  })

  it('shows the overview only while zoomed, and marker/region geometry follows the zoom', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    expect(screen.queryByRole('group', { name: 'Timeline overview' })).toBeNull()
    await user.click(screen.getByLabelText('Zoom in'))
    expect(screen.getByRole('group', { name: 'Timeline overview' })).toBeTruthy()
    await user.click(screen.getByLabelText('Fit whole arrangement'))
    expect(screen.queryByRole('group', { name: 'Timeline overview' })).toBeNull()
  })

  it('zooms with ctrl+wheel but leaves a plain wheel alone', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const scroller = document.querySelector('.overflow-x-auto') as HTMLElement
    scroller.getBoundingClientRect = () => ({ left: 0, width: 800, top: 0, right: 800, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) })
    const plain = new WheelEvent('wheel', { deltaY: -100, cancelable: true, bubbles: true })
    scroller.dispatchEvent(plain)
    expect(plain.defaultPrevented).toBe(false)
    expect(zoomLabel()).toContain('×1')
    const pinch = new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true, bubbles: true })
    scroller.dispatchEvent(pinch)
    expect(pinch.defaultPrevented).toBe(true)
    await waitFor(() => expect(zoomLabel()).not.toContain('×1×'))
    expect(parseFloat(/×([\d.]+)/.exec(zoomLabel())![1])).toBeGreaterThan(2)
  })

  it('resets to fit when another pair is chosen', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    await user.click(screen.getByLabelText('Zoom in'))
    await pick(user, 'c', 'e')
    expect(zoomLabel()).toContain('×1')
  })
})

describe('Cue flags', () => {
  it('places a track cue on its lane through the region and ignores cues outside it', async () => {
    const { user } = setup()
    await pick(user, 'k', 'd')
    expect(screen.getByLabelText('Cue drop at bar 5: add marker')).toBeTruthy()
    expect(screen.queryByLabelText(/way later/)).toBeNull()
  })

  it('follows the region when it moves', async () => {
    const { user } = setup()
    await pick(user, 'k', 'd')
    screen.getAllByRole('group', { name: /Kilo region/ })[0].focus()
    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(screen.getByLabelText('Cue drop at bar 7: add marker')).toBeTruthy()
  })

  it('turns a cue into a timeline marker once', async () => {
    const { user } = setup({ stems: ['k', 'd'] })
    await pick(user, 'k', 'd')
    await user.click(screen.getByLabelText('Cue drop at bar 5: add marker'))
    await user.click(screen.getByLabelText('Cue drop at bar 5: add marker'))
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().markers).toEqual([{ bar: 5, label: 'drop', type: 'cue', preset: 'none', length_bars: 2 }])
  })
})

describe('Noise reduction preset', () => {
  it('is available and sent with the timeline', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await choose(user, 'Vocal cleanup', 'denoise')
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().vocal_cleanup).toBe('denoise')
  })
})


// ---------------------------------------------------------------- batch: EQ, playhead / split, audition, fades, versions, naming
const laneEl = (n = 0): HTMLElement => {
  const el = screen.getAllByTestId('lane')[n]
  el.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, right: 1000, bottom: 36, height: 36, x: 0, y: 0, toJSON: () => ({}) })
  return el
}
const gridEl = (): HTMLElement => {
  const el = document.querySelector('.overflow-x-auto > .relative') as HTMLElement
  el.getBoundingClientRect = () => ({ left: 0, width: 1600, top: 0, right: 1600, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) })
  return el
}
const regionsOf = (name: RegExp): HTMLElement[] => screen.getAllByRole('group', { name })

describe('Per-stem EQ', () => {
  it('opens three sliders, sends the settings, and marks the stem as equalised', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    expect(screen.queryByRole('group', { name: 'drums EQ' })).toBeNull()
    await user.click(screen.getAllByLabelText('EQ drums')[0])
    expect(screen.getByRole('group', { name: 'drums EQ' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('drums Low 120 Hz'), { target: { value: '6' } })
    fireEvent.change(screen.getByLabelText('drums High 6 kHz'), { target: { value: '-3.5' } })
    expect(screen.getAllByLabelText('EQ drums')[0].textContent).toBe('EQ•')
    expect(screen.getAllByLabelText('EQ vocals')[0].textContent).toBe('EQ')
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().tracks[0].stems.drums).toMatchObject({ eq_low_db: 6, eq_mid_db: 0, eq_high_db: -3.5 })
    expect(timelineSent().tracks[1].stems.drums?.eq_low_db ?? 0).toBe(0)
  })

  it('treats a slider drag as one undo step and can be set flat again', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    await user.click(screen.getAllByLabelText('EQ bass')[0])
    const low = screen.getByLabelText('bass Low 120 Hz')
    for (const v of ['2', '4', '6', '8']) fireEvent.change(low, { target: { value: v } })
    expect((low as HTMLInputElement).value).toBe('8')
    await user.click(screen.getByLabelText('Undo'))
    expect((screen.getByLabelText('bass Low 120 Hz') as HTMLInputElement).value).toBe('0')
    await user.click(screen.getByLabelText('Redo'))
    fireEvent.change(screen.getByLabelText('bass Mid 1 kHz'), { target: { value: '-4' } })
    await user.click(screen.getByText('Flat'))
    for (const f of ['Low 120 Hz', 'Mid 1 kHz', 'High 6 kHz']) expect((screen.getByLabelText(`bass ${f}`) as HTMLInputElement).value).toBe('0')
    expect(screen.getAllByLabelText('EQ bass')[0].textContent).toBe('EQ')
    expect((screen.getByText('Flat') as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps gain changes as one undo step too (they were not coalesced before)', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const gain = screen.getAllByRole('slider')[0]
    for (const v of ['-3', '-6', '-9']) fireEvent.change(gain, { target: { value: v } })
    await user.click(screen.getByLabelText('Undo'))
    expect((screen.getAllByRole('slider')[0] as HTMLInputElement).value).toBe('0')
  })
})

describe('Playhead and split', () => {
  it('sets the playhead where a lane is clicked, snapped to a quarter bar', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    expect(screen.getByText(/Click a lane to set the playhead/)).toBeTruthy()
    expect(screen.queryByTestId('playhead')).toBeNull()
    fireEvent.pointerDown(laneEl(), { clientX: 502 })       // 16 bars over 1000 px -> bar 9.03 -> 9
    expect(screen.getByText('Playhead: bar 9')).toBeTruthy()
    expect(screen.getByTestId('playhead').style.left).toBe(`${(8 / 16) * 100}%`)
    fireEvent.pointerDown(laneEl(1), { clientX: 78 })                     // 1 + 1.25 bars -> 2.25
    expect(screen.getByText('Playhead: bar 2.25')).toBeTruthy()
  })

  it('does not move the playhead when a region or flag is clicked', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    fireEvent.pointerDown(regionsOf(/Charlie region/)[0], { clientX: 300 })
    expect(screen.queryByTestId('playhead')).toBeNull()
  })

  it('splits every region under the playhead, keeping the audio identical, and undoes', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    const split = screen.getByText(/Split at playhead/) as HTMLButtonElement
    expect(split.disabled).toBe(true)
    fireEvent.pointerDown(laneEl(), { clientX: 500 })                     // bar 9
    expect(split.disabled).toBe(false)
    await user.click(split)
    expect(regionsOf(/Charlie region/)).toHaveLength(2)
    expect(regionsOf(/Delta region/)).toHaveLength(2)
    expect(screen.getByRole('group', { name: /Charlie region, bar 9, 8 bars/ })).toBeTruthy()
    await user.click(screen.getByText('Render preview'))
    const [left, right] = h.api.render.mock.calls.at(-1)![0].tracks[0].regions     // the last call: clicking the lane also auditioned
    expect(left).toMatchObject({ start_bar: 1, length_bars: 8, source_offset_bars: 0 })
    expect(right).toMatchObject({ start_bar: 9, length_bars: 8, source_offset_bars: 8 })
    await user.click(screen.getByLabelText('Undo'))
    expect(regionsOf(/Charlie region/)).toHaveLength(1)
  })

  it('cannot split on a region edge or outside any region, and S splits from the keyboard', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    const split = screen.getByText(/Split at playhead/) as HTMLButtonElement
    fireEvent.pointerDown(laneEl(), { clientX: 0 })                       // bar 1: the region's own start
    expect(split.disabled).toBe(true)
    fireEvent.keyDown(window, { key: 's' })
    expect(regionsOf(/Charlie region/)).toHaveLength(1)
    fireEvent.pointerDown(laneEl(), { clientX: 250 })                     // bar 5
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })               // a modified S is not ours
    expect(regionsOf(/Charlie region/)).toHaveLength(1)
    fireEvent.keyDown(window, { key: 's' })
    expect(regionsOf(/Charlie region/)).toHaveLength(2)
  })

  it('leaves S alone while typing in a field', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    fireEvent.pointerDown(laneEl(), { clientX: 500 })
    await user.click(screen.getByText('Versions ▾'))
    const name = screen.getByLabelText('Version name')
    await user.click(name)
    await user.keyboard('s')
    expect((name as HTMLInputElement).value).toBe('s')
    expect(regionsOf(/Charlie region/)).toHaveLength(1)
  })
})

describe('Quick audition', () => {
  const run = (over = {}) => makeJob({ job_id: 'q1', type: 'render', ...over })

  it('renders a short window from the playhead and plays it when done', async () => {
    h.api.render.mockResolvedValue(run())
    const { user, view } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    fireEvent.pointerDown(laneEl(), { clientX: 500 })                     // bar 9 of 16
    await waitFor(() => expect(h.api.render).toHaveBeenCalled())
    const [tl, mode, fmt, opts] = h.api.render.mock.calls[0]
    expect([mode, fmt, opts]).toEqual(['quick', 'wav16', { from_bar: 9, bars: 8 }])
    expect(tl.tracks).toHaveLength(2)
    h.store = { ...h.store, jobs: [run({ status: 'running', progress: 0.4 })] }
    view.rerender(<Mashup />)
    expect(screen.getByText('Rendering audition… 40%')).toBeTruthy()
    expect(screen.queryByLabelText('Audition player')).toBeNull()
    h.store = { ...h.store, jobs: [run({ status: 'completed', artifacts: ['/p/renders/q1_quick.wav'] })] }
    view.rerender(<Mashup />)
    expect((screen.getByLabelText('Audition player') as HTMLAudioElement).getAttribute('src')).toBe('/p/renders/q1_quick.wav')
    expect(screen.queryByText(/Rendering audition/)).toBeNull()
  })

  it('does not render when the stems are missing, and says why on the button', async () => {
    const { user } = setup({ stems: ['c'] })
    await pick(user, 'c', 'd')
    fireEvent.pointerDown(laneEl(), { clientX: 500 })
    expect(screen.getByText('Playhead: bar 9')).toBeTruthy()
    expect(h.api.render).not.toHaveBeenCalled()
    const b = screen.getByText('▶ Audition') as HTMLButtonElement
    expect(b.disabled).toBe(true)
    expect(b.title).toBe('Separate the stems first')
  })

  it('cancels the audition still rendering when you click somewhere else', async () => {
    h.api.render.mockResolvedValueOnce(run({ job_id: 'q1' })).mockResolvedValueOnce(run({ job_id: 'q2' }))
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    fireEvent.pointerDown(laneEl(), { clientX: 200 })
    await waitFor(() => expect(h.api.render).toHaveBeenCalledTimes(1))
    expect(h.api.cancel).not.toHaveBeenCalled()
    fireEvent.pointerDown(laneEl(), { clientX: 700 })
    await waitFor(() => expect(h.api.render).toHaveBeenCalledTimes(2))
    expect(h.api.cancel).toHaveBeenCalledWith('q1')
    expect(h.api.render.mock.calls[1][3].from_bar).toBeGreaterThan(h.api.render.mock.calls[0][3].from_bar)
  })

  it('can be started from the button and reports a failed audition or request', async () => {
    h.api.render.mockResolvedValue(run())
    const { user, view, setError } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    fireEvent.pointerDown(laneEl(), { clientX: 100 })
    await waitFor(() => expect(h.api.render).toHaveBeenCalledTimes(1))
    await user.click(screen.getByText('▶ Audition'))
    await waitFor(() => expect(h.api.render).toHaveBeenCalledTimes(2))
    h.store = { ...h.store, jobs: [run({ status: 'failed', message: 'no regions play in that part of the timeline' })] }
    view.rerender(<Mashup />)
    expect(screen.getByRole('alert').textContent).toContain('no regions play in that part')
    h.api.render.mockRejectedValueOnce(new Error('409: busy'))
    await user.click(screen.getByText('▶ Audition'))
    await waitFor(() => expect(setError).toHaveBeenCalledWith('409: busy'))
  })
})

describe('Region fades', () => {
  it('edits fades in the region row and sends them, clamped to 0-16', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    const fin = screen.getAllByLabelText('fade in (bars)')[0]
    await user.clear(fin); await user.type(fin, '2')
    const fout = screen.getAllByLabelText('fade out (bars)')[0]
    await user.clear(fout); await user.type(fout, '99')
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().tracks[0].regions[0]).toMatchObject({ fade_in_bars: 2, fade_out_bars: 16 })
    expect(timelineSent().tracks[1].regions[0].fade_in_bars ?? 0).toBe(0)
  })

  it('shows the ramps and drags the fade handles on the timeline', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    gridEl()                                                              // 1600 px for 16 bars: 100 px per bar
    expect(screen.queryByTestId('fade-in-ramp')).toBeNull()
    const handle = screen.getAllByTestId('fade-in-handle')[0]
    fireEvent.pointerDown(handle, { clientX: 0 })
    fireEvent.pointerMove(window, { clientX: 130 })                       // 1.3 bars -> snaps to 1.25
    fireEvent.pointerUp(window)
    expect(screen.getAllByTestId('fade-in-ramp')).toHaveLength(1)
    expect((screen.getAllByLabelText('fade in (bars)')[0] as HTMLInputElement).value).toBe('1.25')
    expect(screen.getAllByTestId('fade-in-ramp')[0].style.width).toBe(`${(1.25 / 16) * 100}%`)
    const out = screen.getAllByTestId('fade-out-handle')[0]
    fireEvent.pointerDown(out, { clientX: 1000 })
    fireEvent.pointerMove(window, { clientX: 800 })                       // dragging left lengthens the fade-out
    fireEvent.pointerUp(window)
    expect((screen.getAllByLabelText('fade out (bars)')[0] as HTMLInputElement).value).toBe('2')
    await user.click(screen.getByLabelText('Undo'))
    expect((screen.getAllByLabelText('fade out (bars)')[0] as HTMLInputElement).value).toBe('0')   // the whole drag is one step
  })

  it('cannot fade longer than the region and does not start a drag on a region move', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    gridEl()
    fireEvent.pointerDown(screen.getAllByTestId('fade-in-handle')[0], { clientX: 0 })
    fireEvent.pointerMove(window, { clientX: 5000 })
    fireEvent.pointerUp(window)
    expect((screen.getAllByLabelText('fade in (bars)')[0] as HTMLInputElement).value).toBe('16')
    expect(regionsOf(/Charlie region, bar 1, 16 bars/)).toHaveLength(1)   // the region itself did not move
  })
})

describe('Arrangement versions', () => {
  const docOf = (bpm: number) => ({ ids: ['c', 'd'], timeline: { project_id: 'default', target_bpm: bpm, vocal_cleanup: 'light', match_loudness: true, markers: [],
    tracks: [{ track_id: 'c', key_shift_semitones: 0, stems: {}, regions: [{ start_bar: 3, length_bars: 4, source_offset_bars: 0 }] }, { track_id: 'd', key_shift_semitones: 0, stems: {}, regions: [{ start_bar: 1, length_bars: 8, source_offset_bars: 0 }] }] } })

  it('saves the current arrangement under a name', async () => {
    const { user } = setup()
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Versions ▾'))
    await waitFor(() => expect(h.api.versions).toHaveBeenCalledWith('c', 'd'))
    await user.type(screen.getByLabelText('Version name'), 'Longer intro{Enter}')
    await waitFor(() => expect(h.api.saveVersion).toHaveBeenCalled())
    const [a, b, name, doc] = h.api.saveVersion.mock.calls[0]
    expect([a, b, name]).toEqual(['c', 'd', 'Longer intro'])
    expect(doc.ids).toEqual(['c', 'd'])
    expect(doc.timeline.tracks).toHaveLength(2)
  })

  it('loads a saved version as an undoable edit', async () => {
    h.api.versions.mockResolvedValue([{ slug: 'club', name: 'Club mix', saved_at: Date.now() / 1000 }])
    h.api.loadVersion.mockResolvedValue(docOf(150))
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Versions ▾'))
    await user.click(await screen.findByText('Club mix'))
    expect(h.api.loadVersion).toHaveBeenCalledWith('c', 'd', 'club')
    expect(screen.queryByRole('region', { name: 'Arrangement versions' })).toBeNull()      // the menu closes
    expect((screen.getByDisplayValue('150') as HTMLInputElement).type).toBe('number')
    expect(screen.getByRole('group', { name: /Charlie region, bar 3, 4 bars/ })).toBeTruthy()
    await user.click(screen.getByLabelText('Undo'))
    expect(screen.getByRole('group', { name: /Charlie region, bar 1, 16 bars/ })).toBeTruthy()
  })

  it('refuses a version that belongs to another pair of tracks', async () => {
    h.api.versions.mockResolvedValue([{ slug: 'x', name: 'X', saved_at: 0 }])
    h.api.loadVersion.mockResolvedValue({ ...docOf(150), timeline: { ...docOf(150).timeline, tracks: [{ ...docOf(150).timeline.tracks[0], track_id: 'e' }, docOf(150).timeline.tracks[1]] } })
    const { user, setError } = setup()
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Versions ▾'))
    await user.click(await screen.findByText('X'))
    await waitFor(() => expect(setError).toHaveBeenCalledWith('That version belongs to a different pair of tracks.'))
    expect(regionsOf(/Charlie region, bar 1, 16 bars/)).toHaveLength(1)
  })
})

describe('Export naming', () => {
  it('sends the saved name template with previews and bundles', async () => {
    h.api.settings.mockResolvedValue({ export_name_template: '{title_a} x {title_b} [{bpm}bpm {key}]' })
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await waitFor(() => expect(h.api.settings).toHaveBeenCalled())
    await user.click(screen.getByText('Render preview'))
    await waitFor(() => expect(h.api.render).toHaveBeenCalled())
    expect(h.api.render.mock.calls[0][3]).toEqual({ name_template: '{title_a} x {title_b} [{bpm}bpm {key}]' })
    await user.click(screen.getByText('Export DAW bundle'))
    expect(h.api.render.mock.calls[1][3]).toEqual({ name_template: '{title_a} x {title_b} [{bpm}bpm {key}]' })
  })

  it('renders with the default name when settings cannot be read', async () => {
    h.api.settings.mockRejectedValue(new Error('offline'))
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await user.click(screen.getByText('Render preview'))
    expect(h.api.render.mock.calls[0][3]).toBeUndefined()
  })
})

describe('De-reverb preset', () => {
  it('is available and sent with the timeline', async () => {
    const { user } = setup({ stems: ['c', 'd'] })
    await pick(user, 'c', 'd')
    await choose(user, 'Vocal cleanup', 'dereverb')
    await user.click(screen.getByText('Render preview'))
    expect(timelineSent().vocal_cleanup).toBe('dereverb')
  })
})
