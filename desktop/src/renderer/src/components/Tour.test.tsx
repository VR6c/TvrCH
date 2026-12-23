// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TOUR } from '../tourSteps'
import { Tour } from './Tour'

beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); document.body.innerHTML = '' })

const withAnchors = (): void => {
  for (const [name, r] of Object.entries({ library: [0, 48, 250, 700], 'nav-track': [90, 8, 50, 24], 'nav-mashup': [150, 8, 60, 24], jobs: [900, 8, 80, 30], settings: [1100, 8, 30, 30] })) {
    const el = document.createElement('div')
    el.dataset.tour = name
    el.getBoundingClientRect = () => ({ left: r[0], top: r[1], width: r[2], height: r[3], right: r[0] + r[2], bottom: r[1] + r[3], x: r[0], y: r[1], toJSON: () => ({}) })
    document.body.appendChild(el)
  }
}
const step = (): string => screen.getByRole('dialog').querySelector('.font-semibold')!.textContent!

describe('Tour', () => {
  it('starts with the welcome step, no highlight, and focus on Next', () => {
    render(<Tour onClose={vi.fn()} />)
    expect(step()).toBe(TOUR[0].title)
    expect(screen.getByLabelText(`Step 1 of ${TOUR.length}`)).toBeTruthy()
    expect(screen.queryByTestId('tour-highlight')).toBeNull()
    expect(document.activeElement).toBe(screen.getByText('Next'))
    expect((screen.getByText('Back') as HTMLButtonElement).disabled).toBe(true)
  })

  it('walks through every step with Next and Back', async () => {
    const user = userEvent.setup()
    render(<Tour onClose={vi.fn()} />)
    for (let i = 1; i < TOUR.length; i++) {
      await user.click(screen.getByText('Next'))
      expect(step()).toBe(TOUR[i].title)
    }
    expect(screen.getByText('Done')).toBeTruthy()
    expect(screen.queryByText('Skip tour')).toBeNull()
    await user.click(screen.getByText('Back'))
    expect(step()).toBe(TOUR[TOUR.length - 2].title)
  })

  it('highlights the real control for a step and places the card beside it', async () => {
    withAnchors()
    const user = userEvent.setup()
    render(<Tour onClose={vi.fn()} />)
    await user.click(screen.getByText('Next'))                          // library: left 0, 250 wide
    const ring = screen.getByTestId('tour-highlight')
    expect(ring.style.left).toBe('-4px')
    expect(ring.style.width).toBe('258px')
    expect(parseFloat(screen.getByRole('dialog').style.left)).toBeGreaterThanOrEqual(250)    // to the right of the anchor
    await user.click(screen.getByText('Next'))
    expect(screen.getByTestId('tour-highlight').style.left).toBe('86px')                    // moves to the next control
  })

  it('falls back to a centred card when a control is not on screen', async () => {
    const user = userEvent.setup()
    render(<Tour onClose={vi.fn()} />)                                    // no anchors in the document
    await user.click(screen.getByText('Next'))
    expect(screen.queryByTestId('tour-highlight')).toBeNull()
    expect(step()).toBe(TOUR[1].title)
  })

  it('closes with Skip, Done, Escape or a click outside, and remembers it each time', async () => {
    const user = userEvent.setup()
    for (const close of [
      async () => user.click(screen.getByText('Skip tour')),
      async () => { for (let i = 1; i < TOUR.length; i++) await user.click(screen.getByText('Next')); await user.click(screen.getByText('Done')) },
      async () => { fireEvent.keyDown(window, { key: 'Escape' }) },
      async () => { await user.click(document.querySelector('[aria-hidden="true"]')!) }
    ]) {
      localStorage.clear()
      const onClose = vi.fn()
      const { unmount } = render(<Tour onClose={onClose} />)
      await close()
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(localStorage.getItem('tvr.tourDone')).toBe('1')
      unmount()
    }
  })

  it('steps with the arrow keys, never past either end', () => {
    render(<Tour onClose={vi.fn()} />)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(step()).toBe(TOUR[0].title)
    for (let i = 0; i < TOUR.length + 3; i++) fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(step()).toBe(TOUR[TOUR.length - 1].title)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(step()).toBe(TOUR[TOUR.length - 2].title)
  })

  it('is an announced modal dialog whose text is described to screen readers', () => {
    render(<Tour onClose={vi.fn()} />)
    const d = screen.getByRole('dialog', { name: 'Welcome tour' })
    expect(d.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById(d.getAttribute('aria-describedby')!)!.textContent).toBe(TOUR[0].body)
  })
})
