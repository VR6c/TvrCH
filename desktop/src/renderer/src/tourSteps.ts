export interface TourStep { id: string; anchor: string | null; title: string; body: string }

export const TOUR_KEY = 'tvr.tourDone'

export const TOUR: TourStep[] = [
  { id: 'welcome', anchor: null, title: 'Welcome to TVR Mashup Studio', body: 'A short tour of the five places you will use most. It takes about a minute, and you can reopen it any time from Settings.' },
  { id: 'library', anchor: 'library', title: 'Your library', body: 'Add audio files, or scan a whole folder. Each track gets its BPM and key detected automatically. Search, sort, or tick "Fits selected" to see which tracks mix well with the one you picked.' },
  { id: 'track', anchor: 'nav-track', title: 'Prepare a track', body: 'Check the detected tempo and key (they are only suggestions), fix the downbeat on the waveform, then separate the stems. Generate chords, bass and lead as MIDI here too.' },
  { id: 'mashup', anchor: 'nav-mashup', title: 'Build a mashup', body: 'Pick two tracks. Drag regions on the timeline, add markers with transitions, then render a preview or export a bundle for your DAW. Your work is saved automatically.' },
  { id: 'jobs', anchor: 'jobs', title: 'Background jobs', body: 'Separating stems and rendering take a while, so they run in the background. Watch progress here, cancel, or retry. You get a notification when something finishes.' },
  { id: 'settings', anchor: 'settings', title: 'Settings and help', body: 'Library folders, stem model, backups, disk cleanup and a health check live in Settings. Press ? any time to see every keyboard shortcut.' }
]

export interface Rect { left: number; top: number; width: number; height: number }

/** Where to put a popover of `pop` size next to `anchor`, kept inside the viewport. A missing anchor centres it. */
export function placePopover(anchor: Rect | null, pop: { width: number; height: number }, view: { width: number; height: number }, gap = 12): { left: number; top: number; placement: 'center' | 'right' | 'below' | 'left' | 'above' } {
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
  if (!anchor || (anchor.width === 0 && anchor.height === 0)) {
    return { left: (view.width - pop.width) / 2, top: Math.max(24, (view.height - pop.height) / 3), placement: 'center' }
  }
  const fitsRight = anchor.left + anchor.width + gap + pop.width <= view.width
  const fitsBelow = anchor.top + anchor.height + gap + pop.height <= view.height
  if (fitsRight) return { left: anchor.left + anchor.width + gap, top: clamp(anchor.top, 8, view.height - pop.height - 8), placement: 'right' }
  if (fitsBelow) return { left: clamp(anchor.left + anchor.width / 2 - pop.width / 2, 8, view.width - pop.width - 8), top: anchor.top + anchor.height + gap, placement: 'below' }
  if (anchor.left - gap - pop.width >= 0) return { left: anchor.left - gap - pop.width, top: clamp(anchor.top, 8, view.height - pop.height - 8), placement: 'left' }
  return { left: clamp(anchor.left + anchor.width / 2 - pop.width / 2, 8, view.width - pop.width - 8), top: Math.max(8, anchor.top - gap - pop.height), placement: 'above' }
}

export const tourDone = (): boolean => { try { return localStorage.getItem(TOUR_KEY) === '1' } catch { return false } }
export const setTourDone = (done: boolean): void => { try { done ? localStorage.setItem(TOUR_KEY, '1') : localStorage.removeItem(TOUR_KEY) } catch { /* storage blocked */ } }
