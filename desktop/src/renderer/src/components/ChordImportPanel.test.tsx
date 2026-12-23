// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeJob } from '../testUtils'

const h = vi.hoisted(() => ({ store: {} as Record<string, unknown>, api: { midiStyles: vi.fn(), importChords: vi.fn(), midi: vi.fn() } }))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api }))
vi.mock('./FlButton', () => ({ FlButton: ({ label }: { label: string }) => <button>{label}</button> }))
vi.mock('./PianoRoll', () => ({ PianoRoll: (p: { path: string; onSaved(f: string): void }) => <div role="dialog">roll:{p.path.split('/').pop()}<button onClick={() => p.onSaved('/p/midi/edited_1.mid')}>save-roll</button></div> }))
vi.mock('./MidiPreview', () => ({ MidiPreview: ({ path }: { path: string }) => <span>preview:{path.split('/').pop()}</span> }))

import { ChordImportPanel } from './ChordImportPanel'

const found = {
  bpm: 128, key: 'E minor', key_confidence: 0.9, time_signature: [4, 4], bars: 2, warnings: [],
  chords: [{ bar: 1, beats: 4, beat_offset: 0, symbol: 'Em' }, { bar: 2, beats: 4, beat_offset: 0, symbol: 'C' }],
  numerals: ['i', 'VI']
}
const spies = { addJob: vi.fn(), setError: vi.fn() }

beforeEach(() => {
  Object.values(spies).forEach((s) => s.mockReset())
  h.store = { jobs: [], ...spies }
  h.api.midiStyles.mockReset().mockResolvedValue([
    { name: 'vinahouse_drop', label: 'Vinahouse drop', desc: 'Donk', fields: { voicing: 'power', outputs: ['chords', 'bass'] } }
  ])
  h.api.importChords.mockReset().mockResolvedValue(found)
  h.api.midi.mockReset().mockResolvedValue(makeJob({ type: 'midi' }))
  ;(window as unknown as { tvr: unknown }).tvr = { openMidi: vi.fn().mockResolvedValue('/m/prog.mid'), readPickedMidi: vi.fn().mockResolvedValue('TVRoZA=='), startDrag: vi.fn(), reveal: vi.fn() }
})
afterEach(cleanup)

describe('ChordImportPanel', () => {
  it('analyzes a picked file and shows tempo, key and chords with numerals', async () => {
    const user = userEvent.setup()
    render(<ChordImportPanel projectId="p1" name="Song" />)
    await user.click(screen.getByText('Import .mid…'))
    await screen.findByText(/128 BPM · E minor/)
    expect(h.api.importChords).toHaveBeenCalledWith('/m/prog.mid', 'TVRoZA==')
    expect(screen.getByLabelText('Detected chords').textContent).toContain('Em')
  })

  it('generates with the style fields merged with the imported chords and tempo', async () => {
    const user = userEvent.setup()
    render(<ChordImportPanel projectId="p1" name="Song" />)
    await user.click(screen.getByText('Import .mid…'))
    await waitFor(() => expect(screen.getByText('Generate in style')).toBeTruthy())
    await user.click(screen.getByText('Generate in style'))
    const body = h.api.midi.mock.calls[0][0]
    expect(body).toMatchObject({ project_id: 'p1', spec: { voicing: 'power', bpm: 128, bars: 2, key: 'E minor', chords: found.chords } })
    expect(spies.addJob).toHaveBeenCalled()
  })

  it('reports an import error', async () => {
    h.api.importChords.mockRejectedValue(new Error('not a Standard MIDI File'))
    const user = userEvent.setup()
    render(<ChordImportPanel projectId="p1" name="Song" />)
    await user.click(screen.getByText('Import .mid…'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('not a Standard MIDI File'))
  })
})

describe('export', () => {
  it('offers Export .mid… once the job has produced files', async () => {
    h.store = { jobs: [{ ...makeJob({ type: 'midi', job_id: 'j1' }), status: 'completed', artifacts: ['/p/midi/a_combined.mid'] }], ...spies }
    h.api.midi.mockResolvedValue(makeJob({ type: 'midi', job_id: 'j1' }))
    const user = userEvent.setup()
    render(<ChordImportPanel projectId="p1" name="Song" />)
    await user.click(screen.getByText('Import .mid…'))
    await waitFor(() => expect(screen.getByText('Generate in style')).toBeTruthy())
    await user.click(screen.getByText('Generate in style'))
    expect(await screen.findByText('Export .mid…')).toBeTruthy()
    expect(screen.getByText('preview:a_combined.mid')).toBeTruthy()
  })
})

describe('piano roll', () => {
  it('opens a generated file in the piano roll and lists the saved edit', async () => {
    h.store = { jobs: [{ ...makeJob({ type: 'midi', job_id: 'j1' }), status: 'completed', artifacts: ['/p/midi/a_chords.mid'] }], ...spies }
    h.api.midi.mockResolvedValue(makeJob({ type: 'midi', job_id: 'j1' }))
    const user = userEvent.setup()
    render(<ChordImportPanel projectId="p1" name="Song" />)
    await user.click(screen.getByText('Import .mid…'))
    await waitFor(() => expect(screen.getByText('Generate in style')).toBeTruthy())
    await user.click(screen.getByText('Generate in style'))
    await user.click(await screen.findByLabelText('Edit a_chords.mid'))
    expect(screen.getByRole('dialog').textContent).toContain('roll:a_chords.mid')
    await user.click(screen.getByText('save-roll'))
    expect(screen.getByText('preview:edited_1.mid')).toBeTruthy()
  })
})
