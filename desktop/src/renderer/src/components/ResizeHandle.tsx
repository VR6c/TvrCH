interface Props {
  value: number
  min: number
  max: number
  onChange(v: number): void
  onReset(): void
  /** Which edge of the pane the handle sits on: dragging a right-edge handle right grows the pane; a left-edge handle grows it when dragged left. */
  edge: 'right' | 'left'
  label: string
  className?: string
}

/** A thin draggable divider that is also a keyboard-operable separator (←/→ resize, Home resets). */
export function ResizeHandle({ value, min, max, onChange, onReset, edge, label, className = '' }: Props): JSX.Element {
  const sign = edge === 'right' ? 1 : -1
  const start = (e: React.PointerEvent): void => {
    e.preventDefault()
    const x0 = e.clientX, v0 = value
    const move = (ev: PointerEvent): void => onChange(v0 + sign * (ev.clientX - x0))
    const up = (): void => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.cursor = '' }
    document.body.style.cursor = 'col-resize'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const key = (e: React.KeyboardEvent): void => {
    const step = e.shiftKey ? 48 : 16
    if (e.key === 'ArrowRight') { e.preventDefault(); onChange(value + sign * step) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); onChange(value - sign * step) }
    else if (e.key === 'Home') { e.preventDefault(); onReset() }
  }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0}
      title="Drag to resize · double-click or Home to reset"
      className={`absolute top-0 bottom-0 w-1.5 z-20 cursor-col-resize hover:bg-accent/30 focus-visible:bg-accent/40 outline-none ${edge === 'right' ? 'right-0' : 'left-0'} ${className}`}
      onPointerDown={start} onDoubleClick={onReset} onKeyDown={key} />
  )
}
