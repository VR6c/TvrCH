// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CueList } from './CueList'

afterEach(cleanup)
const cues = [{ sec: 12.5, label: 'drop' }, { sec: 75, label: 'outro' }]

describe('CueList', () => {
  it('renders nothing without cues', () => {
    const { container } = render(<CueList cues={[]} duration={200} onChange={vi.fn()} />)
    expect(container.firstChild).toBeNull()
  })

  it('shows times as m:ss.s with labels', () => {
    render(<CueList cues={cues} duration={200} onChange={vi.fn()} />)
    expect((screen.getByLabelText('Cue 1 time') as HTMLInputElement).value).toBe('0:12.5')
    expect((screen.getByLabelText('Cue 2 time') as HTMLInputElement).value).toBe('1:15.0')
    expect((screen.getByLabelText('Cue 2 label') as HTMLInputElement).value).toBe('outro')
  })

  it('commits an edited time on blur, clamped to the track length', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<CueList cues={cues} duration={200} onChange={onChange} />)
    const t = screen.getByLabelText('Cue 1 time')
    await user.clear(t); await user.type(t, '1:30'); await user.tab()
    expect(onChange).toHaveBeenLastCalledWith([{ sec: 90, label: 'drop' }, cues[1]])
    await user.clear(t); await user.type(t, '9:00'); await user.tab()
    expect(onChange).toHaveBeenLastCalledWith([{ sec: 200, label: 'drop' }, cues[1]])
  })

  it('ignores an unparseable or unchanged time', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<CueList cues={cues} duration={200} onChange={onChange} />)
    const t = screen.getByLabelText('Cue 1 time')
    await user.clear(t); await user.type(t, 'soon'); await user.tab()
    await user.click(t); await user.tab()
    expect(onChange).not.toHaveBeenCalled()
    expect((screen.getByLabelText('Cue 1 time') as HTMLInputElement).value).toBe('0:12.5') // reverts
  })

  it('renames, ignores empty names, and removes', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<CueList cues={cues} duration={200} onChange={onChange} />)
    const label = screen.getByLabelText('Cue 1 label')
    await user.clear(label); await user.type(label, 'big drop'); await user.tab()
    expect(onChange).toHaveBeenLastCalledWith([{ sec: 12.5, label: 'big drop' }, cues[1]])
    onChange.mockClear()
    await user.clear(label); await user.tab()
    expect(onChange).not.toHaveBeenCalled()
    await user.click(screen.getByLabelText('Remove cue 2'))
    expect(onChange).toHaveBeenLastCalledWith([cues[0]])
    fireEvent.blur(label)
  })
})
