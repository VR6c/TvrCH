// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings } from '../types'

const h = vi.hoisted(() => ({ setError: vi.fn(), api: { settings: vi.fn(), saveSettings: vi.fn() } }))
vi.mock('../store', () => ({ useStore: () => ({ setError: h.setError }) }))
vi.mock('../api', () => ({ api: h.api }))

vi.mock('./SettingsExtras', () => ({
  AppearanceSection: () => null, BackupSection: () => null, BenchmarkSection: () => null, StorageSection: () => null, UpdatesSection: () => null,
  HealthSection: () => null, NamingSection: () => null
}))

import { SettingsPanel } from './SettingsPanel'

const base: AppSettings = {
  read_roots: ['/Users/me', '/Volumes/Music'], read_roots_locked: false, stem_model: 'htdemucs', device: 'auto',
  stem_models: ['htdemucs', 'htdemucs_ft', 'mdx_extra'], devices: ['auto', 'cpu', 'mps'],
  projects_root: '/studio/projects', data_dir: '/studio/data', tools: { ffmpeg: true, rubberband: false, demucs: true }, update_feed_url: '', export_name_template: '{title_a} x {title_b} [{bpm}bpm {key}]'
}

beforeEach(() => {
  h.setError.mockReset()
  h.api.settings.mockReset().mockResolvedValue(base)
  h.api.saveSettings.mockReset().mockImplementation(async (b) => ({ ...base, ...b }))
  ;(window as unknown as { tvr: unknown }).tvr = {
    openFolder: vi.fn(), reveal: vi.fn(), isPackaged: vi.fn().mockResolvedValue(false),
    setupStatus: vi.fn().mockResolvedValue({ phase: 'running', lines: ['Collecting torch', 'Downloading torch-2.5.whl'] }),
    installStems: vi.fn().mockResolvedValue({ ok: true })
  }
})
afterEach(cleanup)

describe('SettingsPanel', () => {
  it('shows folders, model, device, tools and storage', async () => {
    render(<SettingsPanel />)
    expect(await screen.findByText('/Volumes/Music')).toBeTruthy()
    expect(screen.getByLabelText('Stem model').textContent).toContain('htdemucs')
    expect(screen.getByLabelText('Separation device').textContent).toContain('Auto')
    expect(screen.getByText(/missing — brew install rubberband/)).toBeTruthy()
    expect(screen.getByText('/studio/data')).toBeTruthy()
  })

  it('saves the model and device as soon as they change', async () => {
    const user = userEvent.setup()
    render(<SettingsPanel />)
    await user.click(await screen.findByLabelText('Stem model'))
    await user.click(screen.getByRole('option', { name: 'htdemucs_ft' }))
    expect(h.api.saveSettings).toHaveBeenCalledWith({ stem_model: 'htdemucs_ft' })
    await user.click(screen.getByLabelText('Separation device'))
    await user.click(screen.getByRole('option', { name: 'CPU only' }))
    expect(h.api.saveSettings).toHaveBeenLastCalledWith({ device: 'cpu' })
    await waitFor(() => expect(screen.getByLabelText('Separation device').textContent).toContain('CPU only'))
  })

  it('adds a folder from the picker, ignoring duplicates and canceled dialogs', async () => {
    const user = userEvent.setup()
    render(<SettingsPanel />)
    const add = await screen.findByText('Add folder…')
    vi.mocked(window.tvr.openFolder).mockResolvedValueOnce('/Users/me/crate')
    await user.click(add)
    expect(h.api.saveSettings).toHaveBeenCalledWith({ read_roots: ['/Users/me', '/Volumes/Music', '/Users/me/crate'] })
    h.api.saveSettings.mockClear()
    vi.mocked(window.tvr.openFolder).mockResolvedValueOnce('/Users/me')
    await user.click(add)
    vi.mocked(window.tvr.openFolder).mockResolvedValueOnce(null)
    await user.click(add)
    expect(h.api.saveSettings).not.toHaveBeenCalled()
  })

  it('removes a folder but never the last one', async () => {
    const user = userEvent.setup()
    h.api.saveSettings.mockImplementation(async (b) => ({ ...base, ...b }))
    render(<SettingsPanel />)
    await user.click(await screen.findByLabelText('Remove /Volumes/Music'))
    expect(h.api.saveSettings).toHaveBeenCalledWith({ read_roots: ['/Users/me'] })
    await waitFor(() => expect((screen.getByLabelText('Remove /Users/me') as HTMLButtonElement).disabled).toBe(true))
  })

  it('is read-only for folders when TVR_READ_ROOTS pins them', async () => {
    h.api.settings.mockResolvedValue({ ...base, read_roots_locked: true })
    render(<SettingsPanel />)
    expect(await screen.findByText(/Pinned by the TVR_READ_ROOTS/)).toBeTruthy()
    expect((screen.getByText('Add folder…') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText('Remove /Users/me') as HTMLButtonElement).disabled).toBe(true)
  })

  it('reports a rejected save and a failed load', async () => {
    const user = userEvent.setup()
    h.api.saveSettings.mockRejectedValue(new Error('422: not a folder'))
    render(<SettingsPanel />)
    await user.click(await screen.findByLabelText('Stem model'))
    await user.click(screen.getByRole('option', { name: 'mdx_extra' }))
    await waitFor(() => expect(h.setError).toHaveBeenCalledWith('422: not a folder'))
    cleanup()
    h.api.settings.mockRejectedValue(new Error('500: boom'))
    render(<SettingsPanel />)
    await waitFor(() => expect(h.setError).toHaveBeenCalledWith('500: boom'))
  })
})


describe('Stem separation install (packaged app)', () => {
  const noDemucs = { ...base, tools: { ffmpeg: true, rubberband: true, demucs: false } }

  it('is only offered in a packaged app when demucs is missing', async () => {
    h.api.settings.mockResolvedValue(noDemucs)
    render(<SettingsPanel />)
    await screen.findByText(/missing — pip install/)
    await waitFor(() => expect(window.tvr.isPackaged).toHaveBeenCalled())
    expect(screen.queryByText('Install')).toBeNull() // development build: just the command hint
    cleanup()
    vi.mocked(window.tvr.isPackaged).mockResolvedValue(true)
    h.api.settings.mockResolvedValue(base) // demucs already there
    render(<SettingsPanel />)
    await screen.findByText('/Volumes/Music')
    expect(screen.queryByText('Install')).toBeNull()
  })

  it('installs, shows progress, then refreshes the tool check', async () => {
    const user = userEvent.setup()
    vi.mocked(window.tvr.isPackaged).mockResolvedValue(true)
    h.api.settings.mockResolvedValueOnce(noDemucs).mockResolvedValue(base)
    let finish: (v: { ok: true }) => void = () => undefined
    vi.mocked(window.tvr.installStems).mockReturnValue(new Promise((r) => { finish = r }))
    render(<SettingsPanel />)
    await user.click(await screen.findByText('Install'))
    expect((screen.getByText('Installing…') as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(screen.getByRole('log', { name: 'Install progress' }).textContent).toContain('Downloading torch'), { timeout: 3000 })
    finish({ ok: true })
    await waitFor(() => expect(screen.queryByText('Installing…')).toBeNull())
    await waitFor(() => expect(screen.queryByText('Install')).toBeNull()) // demucs now found
    expect(screen.queryByRole('log', { name: 'Install progress' })).toBeNull()
  })

  it('reports a failed install and lets you retry', async () => {
    const user = userEvent.setup()
    vi.mocked(window.tvr.isPackaged).mockResolvedValue(true)
    h.api.settings.mockResolvedValue(noDemucs)
    vi.mocked(window.tvr.installStems).mockResolvedValue({ ok: false, error: 'Installing stem separation failed: no network' })
    render(<SettingsPanel />)
    await user.click(await screen.findByText('Install'))
    await waitFor(() => expect(h.setError).toHaveBeenCalledWith('Installing stem separation failed: no network'))
    expect((screen.getByText('Install') as HTMLButtonElement).disabled).toBe(false)
  })
})
