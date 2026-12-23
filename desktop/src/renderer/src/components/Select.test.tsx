// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Select } from './Select'

const options = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Bravo' }, { value: 'c', label: 'Charlie' }]
function setup(value = 'a') {
  const onChange = vi.fn()
  const user = userEvent.setup()
  render(<Select aria-label="Pick" value={value} options={options} onChange={onChange} />)
  return { user, onChange }
}

describe('Select', () => {
  afterEach(cleanup)

  it('shows the selected label and opens on click', async () => {
    const { user } = setup('b')
    expect(screen.getByRole('combobox').textContent).toContain('Bravo')
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.click(screen.getByRole('combobox'))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  it('picks an option with the mouse and closes', async () => {
    const { user, onChange } = setup()
    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('option', { name: 'Charlie' }))
    expect(onChange).toHaveBeenCalledWith('c')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('supports the keyboard and Escape', async () => {
    const { user, onChange } = setup()
    screen.getByRole('combobox').focus()
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenCalledWith('b')
    await user.keyboard('{ArrowDown}{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('closes on outside click', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('combobox'))
    await user.click(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('renders group headings once per group', async () => {
    const user = userEvent.setup()
    const grouped = [{ value: 'a', label: 'Alpha', group: 'One' }, { value: 'b', label: 'Bravo', group: 'One' }, { value: 'c', label: 'Charlie', group: 'Two' }]
    render(<Select aria-label="Pick" value="a" options={grouped} onChange={() => undefined} />)
    await user.click(screen.getByRole('combobox'))
    expect(screen.getAllByText(/^(One|Two)$/).map((e) => e.textContent)).toEqual(['One', 'Two'])
    expect(screen.getAllByRole('option')).toHaveLength(3)
  })
})
