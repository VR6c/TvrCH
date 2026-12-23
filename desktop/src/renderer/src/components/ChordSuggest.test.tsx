// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ api: { substitutions: vi.fn(), progressions: vi.fn() } }))
vi.mock('../api', () => ({ api: h.api }))

import { ChordSuggest } from './ChordSuggest'
import { ProgressionPicker } from './ProgressionPicker'

const suggestions = (chords: string[]) => chords.map((chord) => ({
  chord, suggestions: [{ symbol: `${chord}7`, reason: `adds a 7th to ${chord}` }, { symbol: `${chord}sus4`, reason: 'suspended' }]
}))
beforeEach(() => {
  h.api.substitutions.mockReset().mockImplementation(async (chords: string[]) => suggestions(chords))
  h.api.progressions.mockReset().mockResolvedValue([
    { id: 'a', name: 'Vinahouse anthem', mode: 'minor', numerals: 'i VI III VII', desc: 'Classic', chords: ['Em', 'C', 'G', 'D'] },
    { id: 'b', name: 'Two-chord pulse', mode: 'minor', numerals: 'i VII', desc: 'Minimal', chords: ['Em', 'D'] }
  ])
})
afterEach(cleanup)

describe('ChordSuggest', () => {
  it('shows nothing for an empty draft', () => {
    const { container } = render(<ChordSuggest text="  " keyName="Em" onChange={vi.fn()} />)
    expect(container.firstChild).toBeNull()
  })

  it('loads alternatives for the whole draft when a chord is picked, with the key', async () => {
    const user = userEvent.setup()
    render(<ChordSuggest text="Em C G D" keyName="Em" onChange={vi.fn()} />)
    expect(h.api.substitutions).not.toHaveBeenCalled()      // nothing is fetched until you ask
    await user.click(screen.getByRole('button', { name: 'C' }))
    expect(await screen.findByLabelText('Alternatives for C')).toBeTruthy()
    expect(h.api.substitutions).toHaveBeenCalledWith(['Em', 'C', 'G', 'D'], 'Em')
    expect(screen.getByText('C7')).toBeTruthy()
    expect(screen.getByTitle('adds a 7th to C')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'G' }))
    expect(await screen.findByLabelText('Alternatives for G')).toBeTruthy()
    expect(h.api.substitutions).toHaveBeenCalledTimes(1)     // the same draft is not fetched again
  })

  it('replaces just that chord, keeps the other text as typed, and closes the list', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ChordSuggest text="Em  C, G | D" keyName={null} onChange={onChange} />)
    await user.click(screen.getByRole('button', { name: 'C' }))
    await user.click(await screen.findByText('C7'))
    expect(onChange).toHaveBeenCalledWith('Em  C7, G | D')
    expect(screen.queryByLabelText('Alternatives for C')).toBeNull()
    expect(h.api.substitutions).toHaveBeenCalledWith(['Em', 'C', 'G', 'D'], null)
  })

  it('toggles the picked chord off, and refetches when the draft changes', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<ChordSuggest text="Em C" keyName="Em" onChange={vi.fn()} />)
    const c = screen.getByRole('button', { name: 'C' })
    await user.click(c)
    await screen.findByLabelText('Alternatives for C')
    await user.click(c)
    expect(screen.queryByLabelText('Alternatives for C')).toBeNull()
    await user.click(c)
    rerender(<ChordSuggest text="Em C G" keyName="Em" onChange={vi.fn()} />)
    await waitFor(() => expect(h.api.substitutions).toHaveBeenLastCalledWith(['Em', 'C', 'G'], 'Em'))
  })

  it('explains an unplayable chord instead of failing silently', async () => {
    const user = userEvent.setup()
    h.api.substitutions.mockRejectedValue(new Error("422: unsupported chord symbol: 'Xyz'"))
    render(<ChordSuggest text="Em Xyz" keyName="Em" onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Em' }))
    expect((await screen.findByRole('alert')).textContent).toBe("unsupported chord symbol: 'Xyz'")
  })

  it('says when a chord has no alternatives', async () => {
    const user = userEvent.setup()
    h.api.substitutions.mockResolvedValue([{ chord: 'Em', suggestions: [] }])
    render(<ChordSuggest text="Em" keyName="Em" onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Em' }))
    expect(await screen.findByText('No alternatives for this chord.')).toBeTruthy()
  })
})

describe('ProgressionPicker', () => {
  it('stays closed until opened, then lists progressions realised in the key', async () => {
    const user = userEvent.setup()
    render(<ProgressionPicker keyName="Em" onPick={vi.fn()} />)
    expect(h.api.progressions).not.toHaveBeenCalled()
    await user.click(screen.getByText('Browse progressions'))
    expect(await screen.findByText('Vinahouse anthem')).toBeTruthy()
    expect(h.api.progressions).toHaveBeenCalledWith('Em', false)
    expect(screen.getByText('Em C G D')).toBeTruthy() // shown with wider spacing; the matcher normalises whitespace
    expect(screen.getByText('i VI III VII')).toBeTruthy()
  })

  it('fills the draft with the picked chords and closes', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    render(<ProgressionPicker keyName="Em" onPick={onPick} />)
    await user.click(screen.getByText('Browse progressions'))
    await user.click(await screen.findByText('Two-chord pulse'))
    expect(onPick).toHaveBeenCalledWith(['Em', 'D'])
    expect(screen.queryByText('Two-chord pulse')).toBeNull()
  })

  it('can include the other mode and reloads', async () => {
    const user = userEvent.setup()
    render(<ProgressionPicker keyName="Em" onPick={vi.fn()} />)
    await user.click(screen.getByText('Browse progressions'))
    await screen.findByText('Vinahouse anthem')
    await user.click(screen.getByLabelText(/Also show the other mode/))
    await waitFor(() => expect(h.api.progressions).toHaveBeenLastCalledWith('Em', true))
  })

  it('asks for a key when there is none, and reports a failed load', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<ProgressionPicker keyName={null} onPick={vi.fn()} />)
    await user.click(screen.getByText('Browse progressions'))
    expect(screen.getByText(/set its key/)).toBeTruthy()
    expect(h.api.progressions).not.toHaveBeenCalled()
    unmount()
    h.api.progressions.mockRejectedValue(new Error('x'))
    render(<ProgressionPicker keyName="Em" onPick={vi.fn()} />)
    await user.click(screen.getByText('Browse progressions'))
    expect(await screen.findByRole('alert')).toBeTruthy()
  })
})
