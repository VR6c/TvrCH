// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { chooseOption } from '../testUtils'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMidi } from '../midi'
import { hexToBuffer, MIDI_FIXTURES } from '../midiFixtures'
import { fromParsed, pitchRange } from '../pianoRoll'

const h = vi.hoisted(() => ({ api: { writeMidi: vi.fn() }, playMidi: vi.fn(), stop: vi.fn() }))
vi.mock('../api', () => ({ api: h.api, fileUrl: (p: string) => `http://x?path=${p}` }))
vi.mock('../midiSynth', async (orig) => ({ ...(await orig<typeof import('../midiSynth')>()), playMidi: h.playMidi }))

import { BEAT_PX, PianoRoll, ROW_PX } from './PianoRoll'

const FIXTURE = MIDI_FIXTURES['x_chords.mid']
const roll0 = fromParsed(parseMidi(hexToBuffer(FIXTURE)))
const RANGE = pitchRange(roll0)
const cbs = { onClose: vi.fn(), onSaved: vi.fn(), onError: vi.fn() }

async function open(path = '/p/projects/p1/midi/x_chords.mid') {
  render(<PianoRoll path={path} projectId="p1" {...cbs} />)
  const grid = await screen.findByTestId('roll-grid')
  grid.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 400, right: 1000, bottom: 400, x: 0, y: 0, toJSON: () => ({}) })
  return { user: userEvent.setup(), grid }
}
const notes = (): HTMLElement[] => screen.queryAllByTestId('roll-note')
const px = (beat: number, pitch: number) => ({ clientX: beat * BEAT_PX + 1, clientY: (RANGE.hi - pitch) * ROW_PX + 2 })
const noteFor = (start: number, pitch: number): HTMLElement =>
  notes().find((n) => n.style.left === `${start * BEAT_PX}px` && n.style.top === `${(RANGE.hi - pitch) * ROW_PX + 1}px`)!
const dialog = (): HTMLElement => screen.getByRole('dialog', { name: 'Piano roll' })

beforeEach(() => {
  Object.values(cbs).forEach((c) => c.mockReset())
  h.api.writeMidi.mockReset().mockResolvedValue({ path: '/p/projects/p1/midi/x_chords_edited.mid', notes: 7 })
  h.stop.mockReset(); h.playMidi.mockReset().mockResolvedValue({ stop: h.stop })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => hexToBuffer(FIXTURE) }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('loading', () => {
  it('shows every note of the file at its beat and pitch', async () => {
    await open()
    expect(notes()).toHaveLength(6)
    expect(screen.getByText(/6 notes · 0 selected/)).toBeTruthy()
    expect(noteFor(0, 64)).toBeTruthy()          // E4 on beat 1
    expect(noteFor(4, 74)).toBeTruthy()          // D5 (top of the G chord) on bar 2
    expect(noteFor(0, 64).style.width).toBe(`${4 * BEAT_PX - 1}px`)
    expect(screen.getByDisplayValue('x_chords_edited')).toBeTruthy()
  })
  it('reports a file that cannot be loaded and closes', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 404 } as Response)
    render(<PianoRoll path="/p/missing.mid" projectId="p1" {...cbs} />)
    await waitFor(() => expect(cbs.onError).toHaveBeenCalledWith('404: could not load missing.mid'))
    expect(cbs.onClose).toHaveBeenCalled()
  })
  it('reports a file that is not MIDI', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, arrayBuffer: async () => new ArrayBuffer(20) } as Response)
    render(<PianoRoll path="/p/x.mid" projectId="p1" {...cbs} />)
    await waitFor(() => expect(cbs.onError).toHaveBeenCalledWith('not a MIDI file'))
  })
})

describe('adding and selecting', () => {
  it('adds a note where you click, snapped to the grid, and selects it', async () => {
    const { grid } = await open()
    fireEvent.pointerDown(grid, { ...px(5.4, 70) })
    expect(notes()).toHaveLength(7)
    const added = noteFor(5.5, 70)                // 1/16 grid: 5.4 -> 5.5
    expect(added.getAttribute('aria-selected')).toBe('true')
    expect(added.style.width).toBe(`${0.25 * BEAT_PX - 1}px`)
    expect(screen.getByText(/7 notes · 1 selected/)).toBeTruthy()
  })
  it('uses the chosen snap for the new note length', async () => {
    const { user, grid } = await open()
    await chooseOption(user, 'Snap', '1/4')
    fireEvent.pointerDown(grid, { ...px(9.3, 70) })
    expect(noteFor(9, 70).style.width).toBe(`${BEAT_PX - 1}px`)
  })
  it('ignores clicks on an existing note position instead of stacking a duplicate', async () => {
    const { grid } = await open()
    fireEvent.pointerDown(grid, { ...px(5, 70) })
    fireEvent.pointerDown(grid, { ...px(5, 70) })
    expect(notes()).toHaveLength(7)
  })
  it('selects with a click, adds to the selection with shift, and selects all with Ctrl+A', async () => {
    await open()
    fireEvent.pointerDown(noteFor(0, 64), { clientX: 10, clientY: 10 })
    fireEvent.pointerUp(window)
    expect(screen.getByText(/1 selected/)).toBeTruthy()
    fireEvent.pointerDown(noteFor(0, 67), { clientX: 10, clientY: 10, shiftKey: true })
    fireEvent.pointerUp(window)
    expect(screen.getByText(/2 selected/)).toBeTruthy()
    fireEvent.pointerDown(noteFor(0, 67), { clientX: 10, clientY: 10, shiftKey: true })   // shift-click again removes it
    fireEvent.pointerUp(window)
    expect(screen.getByText(/1 selected/)).toBeTruthy()
    fireEvent.keyDown(dialog(), { key: 'a', ctrlKey: true })
    expect(screen.getByText(/6 selected/)).toBeTruthy()
  })
})

describe('moving and resizing', () => {
  it('drags a note in time and pitch, snapped, as one undo step', async () => {
    const { user } = await open()
    const n = noteFor(0, 64)
    fireEvent.pointerDown(n, { clientX: 100, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 100 + 2.1 * BEAT_PX, clientY: 100 - 2.2 * ROW_PX })
    fireEvent.pointerMove(window, { clientX: 100 + 2.6 * BEAT_PX, clientY: 100 - 2 * ROW_PX })
    fireEvent.pointerUp(window)
    expect(noteFor(2.5, 66)).toBeTruthy()          // +2.6 beats snaps to 2.5, +2 rows
    expect(noteFor(0, 64)).toBeUndefined()
    await user.click(screen.getByLabelText('Undo edit'))
    expect(noteFor(0, 64)).toBeTruthy()            // the whole drag undone at once
    await user.click(screen.getByLabelText('Redo edit'))
    expect(noteFor(2.5, 66)).toBeTruthy()
  })
  it('does not shift the other notes while one is dragged (the visible rows stay put)', async () => {
    await open()
    const before = notes().map((n) => n.style.top)
    fireEvent.pointerDown(noteFor(0, 64), { clientX: 100, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 100, clientY: 100 - 2 * ROW_PX })
    fireEvent.pointerUp(window)
    const after = notes().map((n) => n.style.top)
    expect(after.filter((t, i) => t !== before[i])).toHaveLength(1)
    fireEvent.pointerDown(noteFor(0, 64 + 2), { clientX: 100, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 100, clientY: 100 + 40 * ROW_PX })   // far below the visible rows
    fireEvent.pointerUp(window)
    expect(notes()).toHaveLength(6)
  })
  it('moves every selected note together', async () => {
    await open()
    fireEvent.keyDown(dialog(), { key: 'a', ctrlKey: true })
    fireEvent.pointerDown(noteFor(0, 64), { clientX: 0, clientY: 0 })
    fireEvent.pointerMove(window, { clientX: 4 * BEAT_PX, clientY: 0 })
    fireEvent.pointerUp(window)
    expect(notes().map((n) => parseFloat(n.style.left) / BEAT_PX).sort((a, b) => a - b)).toEqual([4, 4, 4, 8, 8, 8])
  })
  it('resizes from the right edge without moving the note', async () => {
    await open()
    const handle = noteFor(4, 74).querySelector('[data-testid="roll-resize"]')!
    fireEvent.pointerDown(handle, { clientX: 0, clientY: 0 })
    fireEvent.pointerMove(window, { clientX: -2 * BEAT_PX, clientY: 50 })
    fireEvent.pointerUp(window)
    const n = noteFor(4, 74)
    expect(n.style.width).toBe(`${2 * BEAT_PX - 1}px`)   // 4 beats shortened by 2
  })
})

describe('keyboard editing', () => {
  it('deletes, transposes and nudges the selection', async () => {
    await open()
    fireEvent.pointerDown(noteFor(0, 64), { clientX: 0, clientY: 0 }); fireEvent.pointerUp(window)
    fireEvent.keyDown(dialog(), { key: 'ArrowUp' })
    expect(noteFor(0, 65)).toBeTruthy()
    fireEvent.keyDown(dialog(), { key: 'ArrowDown', shiftKey: true })
    expect(noteFor(0, 53)).toBeTruthy()
    fireEvent.keyDown(dialog(), { key: 'ArrowRight' })
    expect(noteFor(0.25, 53)).toBeTruthy()
    fireEvent.keyDown(dialog(), { key: 'Delete' })
    expect(notes()).toHaveLength(5)
    expect(screen.getByText(/0 selected/)).toBeTruthy()
    fireEvent.keyDown(dialog(), { key: 'z', ctrlKey: true })
    expect(notes()).toHaveLength(6)
    fireEvent.keyDown(dialog(), { key: 'z', ctrlKey: true, shiftKey: true })
    expect(notes()).toHaveLength(5)
  })
  it('does nothing to notes with an empty selection', async () => {
    await open()
    fireEvent.keyDown(dialog(), { key: 'Delete' })
    fireEvent.keyDown(dialog(), { key: 'ArrowUp' })
    expect(notes()).toHaveLength(6)
    expect(noteFor(0, 64)).toBeTruthy()
  })
  it('edits velocity of the selection from the number box', async () => {
    const { user } = await open()
    expect(screen.queryByLabelText('Velocity')).toBeNull()
    fireEvent.pointerDown(noteFor(0, 64), { clientX: 0, clientY: 0 }); fireEvent.pointerUp(window)
    const v = screen.getByLabelText('Velocity') as HTMLInputElement
    expect(v.value).toBe('90')
    await user.clear(v); await user.type(v, '120')
    await user.click(screen.getByText('Save as new file'))
    await waitFor(() => expect(h.api.writeMidi).toHaveBeenCalled())
    expect(h.api.writeMidi.mock.calls[0][0].notes.find((n: { pitch: number; start: number }) => n.pitch === 64 && n.start === 0).vel).toBe(120)
  })
  it("typing in the name box does not trigger note shortcuts", async () => {
    const { user } = await open()
    fireEvent.keyDown(dialog(), { key: 'a', ctrlKey: true })
    const name = screen.getByLabelText('New file name')
    await user.click(name)
    await user.keyboard('{Backspace}{Backspace}')
    expect(notes()).toHaveLength(6)
  })
})

describe('saving', () => {
  it('writes the edited notes as a new file and reports it', async () => {
    const { user, grid } = await open()
    fireEvent.pointerDown(grid, { ...px(8, 70) })
    const name = screen.getByLabelText('New file name')
    await user.clear(name); await user.type(name, 'my hook')
    await user.click(screen.getByText('Save as new file'))
    await waitFor(() => expect(cbs.onSaved).toHaveBeenCalledWith('/p/projects/p1/midi/x_chords_edited.mid'))
    const body = h.api.writeMidi.mock.calls[0][0]
    expect(body).toMatchObject({ project_id: 'p1', name: 'my hook', bpm: 140 })
    expect(body.notes).toHaveLength(7)
    expect(body.notes[body.notes.length - 1]).toEqual({ start: 8, dur: 0.25, pitch: 70, vel: 100, channel: 0 })
    expect(screen.getByRole('status').textContent).toContain('x_chords_edited.mid')
  })
  it('refuses to save an empty roll or an empty name, and reports a failed save', async () => {
    const { user } = await open()
    const save = screen.getByText('Save as new file') as HTMLButtonElement
    await user.clear(screen.getByLabelText('New file name'))
    expect(save.disabled).toBe(true)
    await user.type(screen.getByLabelText('New file name'), 'a')
    h.api.writeMidi.mockRejectedValueOnce(new Error('422: nope'))
    await user.click(save)
    await waitFor(() => expect(cbs.onError).toHaveBeenCalledWith('422: nope'))
    fireEvent.keyDown(dialog(), { key: 'a', ctrlKey: true })
    fireEvent.keyDown(dialog(), { key: 'Delete' })
    expect(save.disabled).toBe(true)
  })
})

describe('closing', () => {
  it('closes straight away when nothing changed', async () => {
    const { user } = await open()
    await user.click(screen.getByLabelText('Close piano roll'))
    expect(cbs.onClose).toHaveBeenCalled()
  })
  it('asks before throwing away edits, and Escape does the same', async () => {
    const { user, grid } = await open()
    fireEvent.pointerDown(grid, { ...px(8, 70) })
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(screen.getByRole('alert').textContent).toContain('unsaved edits')
    expect(cbs.onClose).not.toHaveBeenCalled()
    await user.click(screen.getByText('Keep editing'))
    expect(screen.queryByRole('alert')).toBeNull()
    await user.click(screen.getByLabelText('Close piano roll'))
    await user.click(screen.getByText('Discard'))
    expect(cbs.onClose).toHaveBeenCalledTimes(1)
  })
  it('does not ask after the edits were saved', async () => {
    const { user, grid } = await open()
    fireEvent.pointerDown(grid, { ...px(8, 70) })
    await user.click(screen.getByText('Save as new file'))
    await screen.findByRole('status')
    await user.click(screen.getByLabelText('Close piano roll'))
    expect(cbs.onClose).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('preview', () => {
  it('plays the edited notes at the file tempo and stops on demand and on unmount', async () => {
    const { user, grid } = await open()
    fireEvent.pointerDown(grid, { ...px(8, 70) })
    await user.click(screen.getByText('▶ Play'))
    await waitFor(() => expect(h.playMidi).toHaveBeenCalled())
    const [midi, voice, bpm, loop] = h.playMidi.mock.calls[0]
    expect(midi.notes).toHaveLength(7)
    expect([voice, bpm, loop]).toEqual(['chords', 140, false])
    await user.click(await screen.findByText('■ Stop'))
    expect(h.stop).toHaveBeenCalledTimes(1)
    await user.click(screen.getByText('▶ Play'))
    await screen.findByText('■ Stop')
    cleanup()
    expect(h.stop).toHaveBeenCalledTimes(2)
  })
  it('picks the bass voice from the file name', async () => {
    const { user } = await open('/p/midi/x_bass_rolling.mid')
    await user.click(screen.getByText('▶ Play'))
    await waitFor(() => expect(h.playMidi.mock.calls[0][1]).toBe('bass'))
  })
})
