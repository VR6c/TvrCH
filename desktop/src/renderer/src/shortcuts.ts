export interface Shortcut { keys: string; action: string; scope: string }

export const isMac = (): boolean => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')
export const mod = (): string => (isMac() ? '⌘' : 'Ctrl+')
const shift = (): string => (isMac() ? '⇧' : 'Shift+')

export function shortcuts(): Shortcut[] {
  const m = mod(), s = shift()
  return [
    { keys: `${m}O`, action: 'Add audio files', scope: 'Anywhere' },
    { keys: `${m}1`, action: 'Track view', scope: 'Anywhere' },
    { keys: `${m}2`, action: 'Mashup view', scope: 'Anywhere' },
    { keys: `${m}3`, action: 'Chords view (import MIDI, generate in a style)', scope: 'Anywhere' },
    { keys: `${m}J`, action: 'Show or hide jobs', scope: 'Anywhere' },
    { keys: `${m},`, action: 'Settings', scope: 'Anywhere' },
    { keys: '?', action: 'This shortcut list', scope: 'Anywhere' },
    { keys: 'Esc', action: 'Close a panel', scope: 'Panels' },
    { keys: `${m}Z`, action: 'Undo', scope: 'Mashup' },
    { keys: `${s}${m}Z`, action: 'Redo', scope: 'Mashup' },
    { keys: '← →', action: 'Move the focused region one bar', scope: 'Mashup timeline' },
    { keys: `${s}← →`, action: 'Resize the focused region', scope: 'Mashup timeline' },
    { keys: `${m}+ scroll`, action: 'Zoom the timeline', scope: 'Mashup timeline' },
    { keys: 'Click a lane', action: 'Set the playhead and hear from there', scope: 'Mashup timeline' },
    { keys: 'S', action: 'Split regions at the playhead', scope: 'Mashup timeline' }
  ]
}

/** True when a key press is meant for a text field, so global shortcuts should stay out of the way. */
export function typingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el || !('tagName' in el)) return false
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable) return true
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button'].includes((el as HTMLInputElement).type)
}
