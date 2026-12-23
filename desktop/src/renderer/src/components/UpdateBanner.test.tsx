// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ api: { settings: vi.fn(), checkUpdates: vi.fn() } }))
vi.mock('../api', () => ({ api: h.api }))

import { UpdateBanner } from './UpdateBanner'

const newer = { available: true, current: '0.1.0', latest: '0.3.0', url: 'https://x.test/dl', notes: 'Faster stems.', checked_at: 0 }

beforeEach(() => {
  localStorage.clear()
  h.api.settings.mockReset().mockResolvedValue({ update_feed_url: 'https://x.test/feed.json' })
  h.api.checkUpdates.mockReset().mockResolvedValue(newer)
  ;(window as unknown as { tvr: unknown }).tvr = { appVersion: vi.fn().mockResolvedValue('0.1.0'), openExternal: vi.fn() }
})
afterEach(cleanup)

describe('UpdateBanner', () => {
  it('offers a newer version with its notes and a download button', async () => {
    const user = userEvent.setup()
    render(<UpdateBanner />)
    expect(await screen.findByText(/Version 0\.3\.0/)).toBeTruthy()
    expect(h.api.checkUpdates).toHaveBeenCalledWith('0.1.0')
    expect(screen.getByRole('status').textContent).toContain('Faster stems.')
    await user.click(screen.getByText('Download'))
    expect(window.tvr.openExternal).toHaveBeenCalledWith('https://x.test/dl')
  })

  it('"Later" hides it for that version but a still newer one shows again', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<UpdateBanner />)
    await user.click(await screen.findByText('Later'))
    expect(screen.queryByRole('status')).toBeNull()
    unmount()
    render(<UpdateBanner />)
    await waitFor(() => expect(h.api.checkUpdates).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('status')).toBeNull() // same version stays dismissed
    cleanup()
    h.api.checkUpdates.mockResolvedValue({ ...newer, latest: '0.4.0' })
    render(<UpdateBanner />)
    expect(await screen.findByText(/Version 0\.4\.0/)).toBeTruthy()
  })

  it('stays silent with no feed, no news, or an unreachable feed', async () => {
    h.api.settings.mockResolvedValue({ update_feed_url: '' })
    const { unmount } = render(<UpdateBanner />)
    await waitFor(() => expect(h.api.settings).toHaveBeenCalled())
    expect(h.api.checkUpdates).not.toHaveBeenCalled()
    unmount()
    h.api.settings.mockResolvedValue({ update_feed_url: 'https://x.test/feed.json' })
    h.api.checkUpdates.mockResolvedValue({ ...newer, available: false })
    const second = render(<UpdateBanner />)
    await waitFor(() => expect(h.api.checkUpdates).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
    second.unmount()
    h.api.checkUpdates.mockRejectedValue(new Error('502'))
    render(<UpdateBanner />)
    await waitFor(() => expect(h.api.checkUpdates).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('has no download button when the feed gives no link', async () => {
    h.api.checkUpdates.mockResolvedValue({ ...newer, url: null })
    render(<UpdateBanner />)
    await screen.findByText(/Version 0\.3\.0/)
    expect(screen.queryByText('Download')).toBeNull()
  })
})
