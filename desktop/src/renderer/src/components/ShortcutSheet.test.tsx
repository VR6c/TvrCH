// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShortcutSheet } from './ShortcutSheet'

afterEach(cleanup)

describe('ShortcutSheet', () => {
  it('lists shortcuts grouped by where they work', () => {
    render(<ShortcutSheet onClose={vi.fn()} />)
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy()
    for (const g of ['Anywhere', 'Mashup', 'Mashup timeline', 'Panels']) expect(screen.getByText(g)).toBeTruthy()
    expect(screen.getByText('Undo')).toBeTruthy()
    expect(screen.getAllByText(/^(⌘|Ctrl\+)[O12J,]$/).length).toBeGreaterThanOrEqual(5)
  })
  it('closes from the button and from the backdrop, and focuses the close button', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { container } = render(<ShortcutSheet onClose={onClose} />)
    expect(document.activeElement).toBe(screen.getByLabelText('Close shortcuts'))
    await user.click(screen.getByLabelText('Close shortcuts'))
    await user.click(container.querySelector('[aria-hidden="true"]')!)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
