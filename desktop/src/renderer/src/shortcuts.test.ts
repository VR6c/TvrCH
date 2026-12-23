// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { shortcuts, typingTarget } from './shortcuts'

describe('shortcuts', () => {
  it('lists every global shortcut the app registers', () => {
    const keys = shortcuts().map((s) => s.action)
    for (const a of ['Add audio files', 'Track view', 'Mashup view', 'Show or hide jobs', 'Settings', 'This shortcut list', 'Undo', 'Redo', 'Split regions at the playhead', 'Set the playhead and hear from there']) expect(keys).toContain(a)
  })
  it('uses a platform modifier on every modified shortcut', () => {
    const undo = shortcuts().find((s) => s.action === 'Undo')!
    expect(undo.keys).toMatch(/^(⌘|Ctrl\+)Z$/)
  })
})

describe('typingTarget', () => {
  const el = (html: string): HTMLElement => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild as HTMLElement }
  it('is true for text fields, selects and textareas', () => {
    for (const h of ['<input type="text">', '<input>', '<input type="search">', '<input type="number">', '<textarea></textarea>', '<select></select>']) expect(typingTarget(el(h)), h).toBe(true)
  })
  it('is false for buttons, checkboxes, ranges and the page', () => {
    for (const h of ['<button></button>', '<input type="checkbox">', '<input type="range">', '<div></div>']) expect(typingTarget(el(h)), h).toBe(false)
    expect(typingTarget(null)).toBe(false)
  })
})
