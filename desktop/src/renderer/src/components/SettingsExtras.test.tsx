// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeJob } from '../testUtils'
import type { AppSettings, Job } from '../types'

const h = vi.hoisted(() => ({
  store: {} as Record<string, unknown>,
  api: {
    saveSettings: vi.fn(), checkUpdates: vi.fn(), storage: vi.fn(), cleanup: vi.fn(),
    backup: vi.fn(), restore: vi.fn(), benchmark: vi.fn(), lastBenchmark: vi.fn(),
    health: vi.fn(), lastHealth: vi.fn(), namingPreview: vi.fn()
  }
}))
vi.mock('../store', () => ({ useStore: () => h.store }))
vi.mock('../api', () => ({ api: h.api }))

import { AppearanceSection, BackupSection, BenchmarkSection, StorageSection, UpdatesSection } from './SettingsExtras'

const base = { update_feed_url: '' } as AppSettings
const spies = { addJob: vi.fn(), setError: vi.fn() }
const setStore = (jobs: Job[] = []): void => { h.store = { jobs, ...spies } }
const usage = {
  projects: [{ project_id: 'p1', total: 5e6, raw: 1e6, stems: 3e6, midi: 100, renders: 5e5, stretch_cache: 4e5, other: 0 }],
  projects_total: 5e6, database: 2048, logs: 1024, total: 5e6 + 3072
}

beforeEach(() => {
  setStore()
  Object.values(spies).forEach((s) => s.mockReset())
  Object.values(h.api).forEach((f) => f.mockReset())
  h.api.storage.mockResolvedValue(usage)
  h.api.lastBenchmark.mockResolvedValue(null)
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  ;(window as unknown as { tvr: unknown }).tvr = {
    appVersion: vi.fn().mockResolvedValue('0.1.0'), openExternal: vi.fn(), saveBackupPath: vi.fn(), openBackupPath: vi.fn()
  }
})
afterEach(cleanup)

describe('AppearanceSection', () => {
  it('switches the theme and remembers the notification choice', async () => {
    const user = userEvent.setup()
    render(<AppearanceSection />)
    await user.click(screen.getByRole('button', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Light' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    const box = screen.getByLabelText(/Notify me when/) as HTMLInputElement
    expect(box.checked).toBe(true)
    await user.click(box)
    expect(localStorage.getItem('tvr.notify')).toBe('off')
  })
})

describe('UpdatesSection', () => {
  it('saves the feed URL, and only offers Check now once one is configured', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn()
    h.api.saveSettings.mockResolvedValue({ ...base, update_feed_url: 'https://x.test/feed.json' })
    render(<UpdatesSection settings={base} onSaved={onSaved} />)
    expect((screen.getByText('Check now') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true)
    await user.type(screen.getByLabelText('Update feed URL'), ' https://x.test/feed.json ')
    await user.click(screen.getByText('Save'))
    expect(h.api.saveSettings).toHaveBeenCalledWith({ update_feed_url: 'https://x.test/feed.json' })
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('reports a newer version with a download link, or that you are current', async () => {
    const user = userEvent.setup()
    const s = { ...base, update_feed_url: 'https://x.test/feed.json' }
    h.api.checkUpdates.mockResolvedValueOnce({ available: true, current: '0.1.0', latest: '0.2.0', url: 'https://x.test/dl', notes: '', checked_at: 0 })
    render(<UpdatesSection settings={s} onSaved={vi.fn()} />)
    await user.click(screen.getByText('Check now'))
    expect(await screen.findByText(/is available \(you have 0.1.0\)/)).toBeTruthy()
    expect(h.api.checkUpdates).toHaveBeenCalledWith('0.1.0')
    await user.click(screen.getByText('Open download page'))
    expect(window.tvr.openExternal).toHaveBeenCalledWith('https://x.test/dl')
    h.api.checkUpdates.mockResolvedValueOnce({ available: false, current: '0.2.0', latest: '0.2.0', url: null, notes: '', checked_at: 0 })
    await user.click(screen.getByText('Check now'))
    expect(await screen.findByText(/You are up to date/)).toBeTruthy()
  })

  it('shows feed problems through the error banner', async () => {
    const user = userEvent.setup()
    h.api.checkUpdates.mockRejectedValue(new Error('502: could not reach the update feed'))
    render(<UpdatesSection settings={{ ...base, update_feed_url: 'https://x.test/f' }} onSaved={vi.fn()} />)
    await user.click(screen.getByText('Check now'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('502: could not reach the update feed'))
  })
})

describe('StorageSection', () => {
  it('shows usage per project', async () => {
    render(<StorageSection />)
    expect(await screen.findByText(/4\.8 MB in total/)).toBeTruthy()
    expect(screen.getByText('p1')).toBeTruthy()
    expect(screen.getByText('2.9 MB')).toBeTruthy() // stems
  })

  it('previews, then frees, exactly the selected kinds and age', async () => {
    const user = userEvent.setup()
    h.api.cleanup.mockResolvedValueOnce({ dry_run: true, freed_bytes: 4_000_000, count: 3, items: [] })
    render(<StorageSection />)
    await screen.findByText('p1')
    await user.click(screen.getByLabelText(/Old DAW bundles/))
    const days = screen.getByLabelText('Older than days')
    await user.clear(days)
    await user.type(days, '7')
    await user.click(screen.getByText('See what would be freed'))
    expect(h.api.cleanup).toHaveBeenLastCalledWith(['stretch_cache', 'old_previews', 'orphan_stems', 'old_bundles'], 7, true)
    expect(await screen.findByText(/3 items, 3\.8 MB/)).toBeTruthy()
    h.api.cleanup.mockResolvedValueOnce({ dry_run: false, freed_bytes: 4_000_000, count: 3, items: [] })
    await user.click(screen.getByText('Free 3.8 MB'))
    expect(h.api.cleanup).toHaveBeenLastCalledWith(['stretch_cache', 'old_previews', 'orphan_stems', 'old_bundles'], 7, false)
    expect(await screen.findByText('Freed 3.8 MB from 3 items.')).toBeTruthy()
    expect(h.api.storage).toHaveBeenCalledTimes(2) // usage refreshed after cleaning
  })

  it('changing the selection discards a stale preview, and an empty plan cannot be run', async () => {
    const user = userEvent.setup()
    h.api.cleanup.mockResolvedValue({ dry_run: true, freed_bytes: 0, count: 0, items: [] })
    render(<StorageSection />)
    await screen.findByText('p1')
    await user.click(screen.getByText('See what would be freed'))
    expect(await screen.findByText('Nothing matches.')).toBeTruthy()
    expect((screen.getByRole('button', { name: /^Free / }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByLabelText(/Unreferenced stems/))
    expect(screen.queryByText('Nothing matches.')).toBeNull()
    await user.click(screen.getByLabelText(/Stretch \/ pitch cache/))
    await user.click(screen.getByLabelText(/Old preview renders/))
    expect((screen.getByText('See what would be freed') as HTMLButtonElement).disabled).toBe(true) // nothing ticked
  })

  it('reports a refused cleanup', async () => {
    const user = userEvent.setup()
    h.api.cleanup.mockRejectedValueOnce(new Error('409: wait for running jobs'))
    render(<StorageSection />)
    await screen.findByText('p1')
    await user.click(screen.getByText('See what would be freed'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('409: wait for running jobs'))
  })
})

describe('BackupSection', () => {
  it('backs up to the chosen file, with or without audio', async () => {
    const user = userEvent.setup()
    h.api.backup.mockResolvedValue(makeJob({ type: 'backup' }))
    vi.mocked(window.tvr.saveBackupPath).mockResolvedValue('/Users/me/lib.zip')
    render(<BackupSection />)
    await user.click(screen.getByText('Back up…'))
    expect(h.api.backup).toHaveBeenCalledWith('/Users/me/lib.zip', false)
    await user.click(screen.getByLabelText(/Include audio and stems/))
    await user.click(screen.getByText('Back up…'))
    expect(h.api.backup).toHaveBeenLastCalledWith('/Users/me/lib.zip', true)
    expect(spies.addJob).toHaveBeenCalledTimes(2)
  })

  it('does nothing when the save dialog is canceled', async () => {
    const user = userEvent.setup()
    vi.mocked(window.tvr.saveBackupPath).mockResolvedValue(null)
    render(<BackupSection />)
    await user.click(screen.getByText('Back up…'))
    expect(h.api.backup).not.toHaveBeenCalled()
  })

  it('asks before restoring, and can back out', async () => {
    const user = userEvent.setup()
    h.api.restore.mockResolvedValue(makeJob({ type: 'restore' }))
    vi.mocked(window.tvr.openBackupPath).mockResolvedValue('/Users/me/lib.zip')
    render(<BackupSection />)
    await user.click(screen.getByText('Restore…'))
    expect(screen.getByRole('alert').textContent).toContain('/Users/me/lib.zip')
    expect(h.api.restore).not.toHaveBeenCalled()
    await user.click(screen.getByText('Cancel'))
    expect(screen.queryByRole('alert')).toBeNull()
    await user.click(screen.getByText('Restore…'))
    await user.click(screen.getByRole('button', { name: 'Restore' }))
    expect(h.api.restore).toHaveBeenCalledWith('/Users/me/lib.zip')
    await waitFor(() => expect(spies.addJob).toHaveBeenCalled())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('skips the confirmation when no file was chosen', async () => {
    const user = userEvent.setup()
    vi.mocked(window.tvr.openBackupPath).mockResolvedValue(null)
    render(<BackupSection />)
    await user.click(screen.getByText('Restore…'))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('BenchmarkSection', () => {
  it('starts a run and shows progress', async () => {
    const user = userEvent.setup()
    h.api.benchmark.mockResolvedValue(makeJob({ type: 'benchmark' }))
    const { rerender } = render(<BenchmarkSection />)
    await user.click(screen.getByText('Run benchmark'))
    expect(spies.addJob).toHaveBeenCalled()
    setStore([makeJob({ type: 'benchmark', status: 'running', progress: 0.4 })])
    rerender(<BenchmarkSection />)
    const b = screen.getByText('Running… 40%') as HTMLButtonElement
    expect(b.disabled).toBe(true)
  })

  it('shows the last result in plain terms', async () => {
    h.api.lastBenchmark.mockResolvedValue({ model: 'htdemucs', device: 'mps', device_setting: 'auto', audio_sec: 20, wall_sec: 8, speed: 2.5, minutes_per_4min_track: 1.6, at: 0 })
    render(<BenchmarkSection />)
    expect(await screen.findByText(/2\.5×/)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(/real time on mps with htdemucs: about 96 s per 4-minute track/)
  })

  it('shows why a run failed', () => {
    setStore([makeJob({ type: 'benchmark', status: 'failed', error_code: 'SEPARATION_FAILED', message: 'demucs not found' })])
    render(<BenchmarkSection />)
    expect(screen.getByText(/SEPARATION_FAILED demucs not found/)).toBeTruthy()
  })
})

// ---------------------------------------------------------------- health, naming, tour link
import { HealthSection, NamingSection } from './SettingsExtras'

describe('HealthSection', () => {
  const report = (results: object[], deep = false) => ({ at: 0, deep, results })
  const r = (id: string, status: string, detail: string, fix = '') => ({ id, label: id.toUpperCase(), status, detail, fix, ms: 5 })

  beforeEach(() => { h.api.lastHealth.mockResolvedValue(null) })

  it('runs the check and the deep check', async () => {
    const user = userEvent.setup()
    h.api.health.mockResolvedValue(makeJob({ type: 'health' }))
    render(<HealthSection />)
    await user.click(screen.getByText('Run health check'))
    expect(h.api.health).toHaveBeenLastCalledWith(false)
    await user.click(screen.getByText('Deep check'))
    expect(h.api.health).toHaveBeenLastCalledWith(true)
    expect(spies.addJob).toHaveBeenCalledTimes(2)
  })

  it('shows every result with its status, and the fix only for problems', async () => {
    h.api.lastHealth.mockResolvedValue(report([r('ffmpeg', 'fail', 'ffmpeg was not found', 'brew install ffmpeg'), r('rubberband', 'warn', 'rubberband missing', 'brew install rubberband'), r('python', 'ok', 'Python 3.11.9', 'ignored')]))
    render(<HealthSection />)
    const list = await screen.findByRole('list', { name: 'Health results' })
    expect(list.querySelectorAll('li')).toHaveLength(3)
    expect(screen.getByLabelText('fail').textContent).toBe('✗')
    expect(screen.getByLabelText('warn').textContent).toBe('!')
    expect(screen.getByLabelText('ok').textContent).toBe('✓')
    expect(screen.getByText('brew install ffmpeg')).toBeTruthy()
    expect(screen.getByText('brew install rubberband')).toBeTruthy()
    expect(screen.queryByText('ignored')).toBeNull()                      // an ok check shows no fix
    expect(screen.getByRole('status').textContent).toBe('2 things need attention.')
  })

  it('says so when everything is fine, and marks a deep run', async () => {
    h.api.lastHealth.mockResolvedValue(report([r('python', 'ok', 'Python 3.12')], true))
    render(<HealthSection />)
    expect((await screen.findByRole('status')).textContent).toBe('Everything checks out. (deep check)')
  })

  it('shows progress while running, refreshes when the job finishes, and reports a crashed job', async () => {
    const { rerender } = render(<HealthSection />)
    setStore([makeJob({ type: 'health', status: 'running', progress: 0.5 })])
    rerender(<HealthSection />)
    expect((screen.getByText('Checking… 50%') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByText('Deep check') as HTMLButtonElement).disabled).toBe(true)
    h.api.lastHealth.mockResolvedValue(report([r('python', 'ok', 'fine')]))
    setStore([makeJob({ type: 'health', status: 'completed' })])
    rerender(<HealthSection />)
    expect(await screen.findByText('Everything checks out.')).toBeTruthy()
    setStore([makeJob({ type: 'health', status: 'failed', error_code: 'INTERNAL_ERROR', message: 'oops' })])
    rerender(<HealthSection />)
    expect(screen.getByText(/INTERNAL_ERROR oops/)).toBeTruthy()
  })

  it('reports a failed request', async () => {
    const user = userEvent.setup()
    h.api.health.mockRejectedValue(new Error('500: no'))
    render(<HealthSection />)
    await user.click(screen.getByText('Run health check'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('500: no'))
  })
})

describe('NamingSection', () => {
  const s = { ...base, export_name_template: '{title_a} x {title_b}' } as AppSettings
  beforeEach(() => {
    h.api.namingPreview.mockImplementation(async (t: string) => {
      if (t.includes('{nope}')) throw new Error('422: unknown placeholder {nope}')
      return { name: t.replace('{title_a}', 'Collect Money').replace('{title_b}', 'Night Drive').replace('{bpm}', '140'), placeholders: ['title_a', 'title_b', 'bpm'] }
    })
  })

  it('previews the name the template produces, from the backend', async () => {
    render(<NamingSection settings={s} onSaved={vi.fn()} />)
    expect(await screen.findByText('Collect Money x Night Drive_preview.wav')).toBeTruthy()
    expect(h.api.namingPreview).toHaveBeenCalledWith('{title_a} x {title_b}')
  })

  it('updates the preview as you type (debounced) and shows why a template is invalid', async () => {
    const user = userEvent.setup()
    render(<NamingSection settings={s} onSaved={vi.fn()} />)
    await screen.findByText(/Collect Money/)
    const box = screen.getByLabelText('Name template')
    await user.clear(box)
    await user.type(box, '{{title_a}-{{bpm}')
    expect(await screen.findByText('Collect Money-140_preview.wav')).toBeTruthy()
    const calls = h.api.namingPreview.mock.calls.length
    expect(calls).toBeLessThan(8)                                         // not one request per keystroke
    await user.type(box, '{{nope}')
    expect((await screen.findByRole('alert')).textContent).toBe('unknown placeholder {nope}')
    expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true)
  })

  it('inserts placeholders from the chips and saves a changed template', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn()
    h.api.saveSettings.mockResolvedValue({ ...s, export_name_template: '{title_a} x {title_b}{bpm}' })
    render(<NamingSection settings={s} onSaved={onSaved} />)
    await screen.findByText(/Collect Money/)
    expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true)          // unchanged
    await user.click(screen.getByText('{bpm}'))
    expect((screen.getByLabelText('Name template') as HTMLInputElement).value).toBe('{title_a} x {title_b}{bpm}')
    await screen.findByText(/140_preview/)
    await user.click(screen.getByText('Save'))
    expect(h.api.saveSettings).toHaveBeenCalledWith({ export_name_template: '{title_a} x {title_b}{bpm}' })
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
  })

  it('does not allow saving an empty template and reports a rejected save', async () => {
    const user = userEvent.setup()
    h.api.saveSettings.mockRejectedValue(new Error('422: empty'))
    render(<NamingSection settings={s} onSaved={vi.fn()} />)
    await screen.findByText(/Collect Money/)
    await user.type(screen.getByLabelText('Name template'), 'x')
    await screen.findByText(/Night Drivex/)
    await user.click(screen.getByText('Save'))
    await waitFor(() => expect(spies.setError).toHaveBeenCalledWith('422: empty'))
    await user.clear(screen.getByLabelText('Name template'))
    expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Tour link in appearance', () => {
  it('offers to show the tour again only when the app provides a handler', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<AppearanceSection />)
    expect(screen.queryByText('Show the welcome tour again')).toBeNull()
    unmount()
    const onShowTour = vi.fn()
    render(<AppearanceSection onShowTour={onShowTour} />)
    await user.click(screen.getByText('Show the welcome tour again'))
    expect(onShowTour).toHaveBeenCalled()
  })
})
