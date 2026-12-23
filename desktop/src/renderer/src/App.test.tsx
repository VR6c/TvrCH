// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ signals: vi.fn() }))
vi.mock('./store', () => ({
  useStore: () => ({ selected: null, live: true, error: null, setError: vi.fn(), jobs: [], tracks: [], ingestPaths: vi.fn() })
}))
vi.mock('./useBackgroundSignals', () => ({ useBackgroundSignals: h.signals }))
vi.mock('./components/Jobs', () => ({ Jobs: () => <div>jobs-panel</div> }))
vi.mock('./components/Library', () => ({ Library: () => <input aria-label="lib-search" /> }))
vi.mock('./components/Mashup', () => ({ Mashup: () => <div>mashup-view</div> }))
vi.mock('./components/TrackPanel', () => ({ TrackPanel: () => null }))
vi.mock('./components/SettingsPanel', () => ({ SettingsPanel: ({ onShowTour }: { onShowTour?: () => void }) => <div>settings-panel<button onClick={onShowTour}>show-tour</button></div> }))
vi.mock('./components/UpdateBanner', () => ({ UpdateBanner: () => <div>update-banner</div> }))
vi.mock('./components/InterruptedBanner', () => ({ InterruptedBanner: () => <div>interrupted-banner</div> }))

import App from './App'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('tvr.tourDone', '1')   // the tour has its own tests
  h.signals.mockReset()
  ;(window as unknown as { tvr: unknown }).tvr = { openAudio: vi.fn().mockResolvedValue([]) }
})
afterEach(cleanup)

describe('shortcut sheet', () => {
  it('opens with ? and closes with Escape', async () => {
    const user = userEvent.setup()
    render(<App />)
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    await user.keyboard('?')
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    await user.keyboard('?')
    await user.keyboard('?') // toggles
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
  })

  it('does not steal ? from a text field', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getAllByLabelText('lib-search')[0])
    await user.keyboard('what?')
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    expect((screen.getAllByLabelText('lib-search')[0] as HTMLInputElement).value).toBe('what?')
  })

  it('also opens from the header button', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByLabelText('Keyboard shortcuts'))
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy()
  })
})

describe('settings drawer', () => {
  it('opens from the gear and with the settings shortcut, and closes with Escape', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByLabelText('Settings'))
    expect(screen.getByText('settings-panel')).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('settings-panel')).toBeNull()
    fireEvent.keyDown(window, { key: ',', ctrlKey: true })
    expect(screen.getByText('settings-panel')).toBeTruthy()
    fireEvent.keyDown(window, { key: ',', ctrlKey: true })
    expect(screen.queryByText('settings-panel')).toBeNull()
  })

  it('jobs and settings are separate drawers', async () => {
    render(<App />)
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true })
    expect(screen.getByText('jobs-panel')).toBeTruthy()
    expect(screen.queryByText('settings-panel')).toBeNull()
  })
})

describe('app shell', () => {
  it('shows the update banner and wires background signals to the live jobs', () => {
    render(<App />)
    expect(screen.getByText('update-banner')).toBeTruthy()
    expect(h.signals).toHaveBeenCalledWith([], [])
  })
})


describe('welcome tour', () => {
  it('opens on the first launch and is remembered once closed', async () => {
    localStorage.removeItem('tvr.tourDone')
    const user = userEvent.setup()
    const { unmount } = render(<App />)
    expect(screen.getByRole('dialog', { name: 'Welcome tour' })).toBeTruthy()
    await user.click(screen.getByText('Skip tour'))
    expect(screen.queryByRole('dialog', { name: 'Welcome tour' })).toBeNull()
    unmount()
    render(<App />)
    expect(screen.queryByRole('dialog', { name: 'Welcome tour' })).toBeNull()
  })

  it('does not open for returning users, and can be reopened from settings', async () => {
    const user = userEvent.setup()
    render(<App />)
    expect(screen.queryByRole('dialog', { name: 'Welcome tour' })).toBeNull()
    await user.click(screen.getByLabelText('Settings'))
    await user.click(screen.getByText('show-tour'))
    expect(screen.getByRole('dialog', { name: 'Welcome tour' })).toBeTruthy()
    expect(screen.queryByText('settings-panel')).toBeNull()               // settings close to make room
  })

  it('has an anchor on every control the tour points at', () => {
    const { container } = render(<App />)
    for (const a of ['library', 'nav-track', 'nav-mashup', 'jobs', 'settings']) expect(container.querySelector(`[data-tour="${a}"]`), a).toBeTruthy()
  })
})

describe('resizable panes', () => {
  const grid = (c: HTMLElement): HTMLElement => c.firstElementChild as HTMLElement

  it('starts at the default library width and resizes from the keyboard, remembering it', async () => {
    const user = userEvent.setup()
    const { container, unmount } = render(<App />)
    expect(grid(container).style.getPropertyValue('--lib-w')).toBe('256px')
    const sep = screen.getByRole('separator', { name: 'Resize library' })
    sep.focus()
    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(grid(container).style.getPropertyValue('--lib-w')).toBe('288px')
    expect(sep.getAttribute('aria-valuenow')).toBe('288')
    expect(localStorage.getItem('tvr.libraryWidth')).toBe('288')
    unmount()
    const again = render(<App />)
    expect(grid(again.container).style.getPropertyValue('--lib-w')).toBe('288px')
  })

  it('drags, clamps to the limits, and resets on double-click', () => {
    const { container } = render(<App />)
    const sep = screen.getByRole('separator', { name: 'Resize library' })
    fireEvent.pointerDown(sep, { clientX: 256 })
    fireEvent.pointerMove(window, { clientX: 9999 })
    expect(grid(container).style.getPropertyValue('--lib-w')).toBe('480px')
    fireEvent.pointerMove(window, { clientX: 0 })
    expect(grid(container).style.getPropertyValue('--lib-w')).toBe('200px')
    fireEvent.pointerUp(window)
    fireEvent.doubleClick(sep)
    expect(grid(container).style.getPropertyValue('--lib-w')).toBe('256px')
  })

  it('the job and settings drawers resize from their left edge, each remembering its own width', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByLabelText('Settings'))
    const sep = screen.getByRole('separator', { name: 'Resize settings panel' })
    expect(sep.getAttribute('aria-valuenow')).toBe('420')
    fireEvent.pointerDown(sep, { clientX: 500 })
    fireEvent.pointerMove(window, { clientX: 400 })                        // dragging left makes it wider
    fireEvent.pointerUp(window)
    expect(sep.getAttribute('aria-valuenow')).toBe('520')
    expect(localStorage.getItem('tvr.settingsWidth')).toBe('520')
    expect(localStorage.getItem('tvr.jobsWidth')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true })
    expect(screen.getByRole('separator', { name: 'Resize jobs panel' }).getAttribute('aria-valuenow')).toBe('360')
  })
})
