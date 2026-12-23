export const MIN_ZOOM = 1
export const MAX_ZOOM = 16

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100))

/** Label spacing (in bars) that keeps ruler numbers readable at this zoom. */
export const rulerStep = (zoom: number): number => (zoom >= 6 ? 1 : zoom >= 3 ? 2 : 4)

/** Visible slice of the timeline as fractions of its full width (for the minimap). */
export function viewport(scrollLeft: number, clientWidth: number, scrollWidth: number): { start: number; size: number } {
  if (scrollWidth <= 0) return { start: 0, size: 1 }
  const size = Math.min(1, clientWidth / scrollWidth)
  return { start: Math.min(1 - size, Math.max(0, scrollLeft / scrollWidth)), size }
}

/** scrollLeft that centres the viewport on a click at `frac` (0..1) of the timeline. */
export function scrollForClick(frac: number, clientWidth: number, scrollWidth: number): number {
  return Math.min(Math.max(0, scrollWidth - clientWidth), Math.max(0, frac * scrollWidth - clientWidth / 2))
}

/** New scrollLeft after changing zoom so the point under the cursor stays put. */
export function scrollAfterZoom(scrollLeft: number, pointerX: number, oldZoom: number, newZoom: number): number {
  return Math.max(0, ((scrollLeft + pointerX) / oldZoom) * newZoom - pointerX)
}
