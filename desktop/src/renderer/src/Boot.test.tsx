// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Boot } from './Boot'

const status = vi.fn()
beforeEach(() => {
  status.mockReset().mockResolvedValue({ phase: 'idle', lines: [] })
  ;(window as unknown as { tvr: unknown }).tvr = { setupStatus: status }
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('Boot', () => {
  it('shows the app once the backend is up', async () => {
    render(<Boot init={() => Promise.resolve()}><div>the-app</div></Boot>)
    expect(await screen.findByText('the-app')).toBeTruthy()
  })

  it('shows a plain start-up message while waiting, without the setup log', async () => {
    render(<Boot init={() => new Promise(() => undefined)}><div>the-app</div></Boot>)
    expect(screen.getByText('Starting audio engine…')).toBeTruthy()
    await waitFor(() => expect(status).toHaveBeenCalled())
    expect(screen.queryByRole('log')).toBeNull()
  })

  it('shows first-launch setup progress and keeps it updated', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    status.mockResolvedValue({ phase: 'running', lines: ['Creating a private Python environment…'] })
    render(<Boot init={() => new Promise(() => undefined)}><div>the-app</div></Boot>)
    expect(await screen.findByText(/Setting up TVR Mashup Studio/)).toBeTruthy()
    expect((await screen.findByRole('log')).textContent).toContain('Creating a private Python environment')
    status.mockResolvedValue({ phase: 'running', lines: ['Creating a private Python environment…', 'Installing audio libraries…'] })
    await act(async () => { await vi.advanceTimersByTimeAsync(800) })
    expect(screen.getByRole('log').textContent).toContain('Installing audio libraries')
  })

  it('stops polling once ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<Boot init={() => Promise.resolve()}><div>the-app</div></Boot>)
    await screen.findByText('the-app')
    const n = status.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(status.mock.calls.length).toBe(n)
  })

  it('explains a failed start, including setup problems', async () => {
    render(<Boot init={() => Promise.reject(new Error('Python 3.11 or newer is required. Install it…'))}><div>the-app</div></Boot>)
    expect(await screen.findByText('Backend failed to start')).toBeTruthy()
    expect(screen.getByText(/Python 3.11 or newer is required/)).toBeTruthy()
    expect(screen.queryByText('the-app')).toBeNull()
  })
})
