const RESET_MS = 2000
const MAX_TAPS = 12

/** Tap-tempo estimator: median of recent tap intervals, restarting after a pause. */
export class TapTempo {
  private taps: number[] = []

  tap(nowMs: number): number | null {
    if (this.taps.length && nowMs - this.taps[this.taps.length - 1] > RESET_MS) this.taps = []
    this.taps.push(nowMs)
    if (this.taps.length > MAX_TAPS) this.taps.shift()
    if (this.taps.length < 3) return null // two taps are one interval: too noisy to trust
    const gaps = this.taps.slice(1).map((t, i) => t - this.taps[i]).sort((a, b) => a - b)
    const median = gaps[Math.floor(gaps.length / 2)]
    return Math.round((60000 / median) * 10) / 10
  }

  get count(): number { return this.taps.length }
  reset(): void { this.taps = [] }
}
