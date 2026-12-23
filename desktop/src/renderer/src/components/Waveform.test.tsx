// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAnalysis, makeTrack } from '../testUtils'

const h = vi.hoisted(() => ({ api: { waveform: vi.fn() } }))
vi.mock('../api', () => ({ api: h.api, fileUrl: (p: string) => p }))

import { Waveform } from './Waveform'

const ctx = { scale: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), fillStyle: '', strokeStyle: '', lineWidth: 1 }
beforeEach(() => {
  h.api.waveform.mockReset().mockResolvedValue({ duration: 30, peaks: [[-0.5, 0.5]] })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const track = makeTrack('t', 'Alpha')
const noop = vi.fn()
const mount = (conf: number[], over = {}) => render(
  <Waveform track={track} analysis={makeAnalysis({ bpm_detected: 120, bpm: 120, downbeat_sec: 1, bar_confidence: conf, ...over })} onNudge={noop} onSetDownbeat={noop} />
)
const bars = (): HTMLElement[] => screen.queryAllByTestId('conf-bar')

describe('grid confidence strip', () => {
  it('draws one coloured segment per bar at the bar position, with a tooltip', () => {
    mount([1, 0.9, 0.6, 0.2])
    expect(bars().map((b) => b.dataset.level)).toEqual(['ok', 'ok', 'warn', 'bad'])
    const second = bars()[1]
    expect(second.title).toBe('Bar 2: grid confidence 90%')
    // 120 bpm = 2 s per bar; downbeat at 1 s; 40 px per second
    expect(second.style.left).toBe(`${(1 + 2) * 40}px`)
    expect(second.style.width).toBe(`${2 * 40 - 1}px`)
  })

  it('summarises how many bars are off and where the worst one is', () => {
    mount([1, 0.9, 0.6, 0.2])
    expect(screen.getByRole('status').textContent).toMatch(/2 of 4 bars may be off the grid, weakest at bar 4/)
  })

  it('says the grid matches when every bar is confident', () => {
    mount([1, 0.95, 0.85])
    expect(screen.getByRole('status').textContent).toBe('Grid matches the beats on all 3 bars.')
  })

  it('can be switched off', async () => {
    const user = userEvent.setup()
    mount([1, 0.2])
    await user.click(screen.getByLabelText('Grid confidence'))
    expect(bars()).toHaveLength(0)
    expect(screen.queryByRole('status')).toBeNull()
    await user.click(screen.getByLabelText('Grid confidence'))
    expect(bars()).toHaveLength(2)
  })

  it('is absent without confidence data', () => {
    mount([])
    expect(bars()).toHaveLength(0)
    expect(screen.queryByLabelText('Grid confidence')).toBeNull()
  })

  it('positions bars on the detected grid, not the half-time reading', () => {
    mount([1, 1], { bpm_scale: 0.5, bpm: 60, bpm_detected: 120, bpm_override: null })
    expect(bars()[1].style.left).toBe(`${(1 + 2) * 40}px`)           // still 2 s bars
  })

  it('follows a manual BPM override', () => {
    mount([1, 1], { bpm_override: 90, bpm: 90 })
    expect(bars()[1].style.left).toBe(`${(1 + 240 / 90) * 40}px`)
  })

  it('still loads the waveform', async () => {
    mount([1])
    await waitFor(() => expect(h.api.waveform).toHaveBeenCalled())
  })
})
