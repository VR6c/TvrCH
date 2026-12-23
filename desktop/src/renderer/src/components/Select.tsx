import { Fragment, useEffect, useId, useRef, useState } from 'react'

export type SelectOption<T extends string> = { value: T; label: string; group?: string }

type Props<T extends string> = {
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
  'aria-label': string
  disabled?: boolean
  className?: string
}

/** Styled replacement for a native <select>: button + listbox with arrow-key, Home/End, Enter/Space and Esc support. */
export function Select<T extends string>({ value, options, onChange, disabled, className = '', ...rest }: Props<T>): JSX.Element {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const listId = useId()
  const selected = options.findIndex((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  const show = (): void => { setActive(Math.max(selected, 0)); setOpen(true) }
  const pick = (i: number): void => { onChange(options[i].value); setOpen(false) }

  const onKeyDown = (e: React.KeyboardEvent): void => {
    const last = options.length - 1
    if (e.key === 'Escape') { if (open) { e.stopPropagation(); setOpen(false) }; return }
    if (e.key === 'Tab') { setOpen(false); return }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      if (!open) return show()
      setActive((a) => e.key === 'Home' ? 0 : e.key === 'End' ? last : Math.min(last, Math.max(0, a + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (open) pick(active); else show()
    }
  }

  return (
    <div ref={root} className={`relative ${className}`} onKeyDown={onKeyDown}>
      <button type="button" role="combobox" aria-label={rest['aria-label']} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={listId} aria-activedescendant={open ? `${listId}-${active}` : undefined} disabled={disabled}
        className="w-full flex items-center justify-between gap-2 text-left"
        onClick={() => (open ? setOpen(false) : show())}>
        <span className="truncate">{options[selected]?.label ?? ''}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className={`shrink-0 text-mute transition-transform ${open ? 'rotate-180' : ''}`}>
          <path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul id={listId} role="listbox" aria-label={rest['aria-label']}
          className="anim-drop absolute left-0 right-0 z-50 mt-1 max-h-60 min-w-max overflow-auto rounded-lg border border-edge bg-panel py-1 shadow-pop">
          {options.map((o, i) => (
            <Fragment key={o.value}>
              {o.group && o.group !== options[i - 1]?.group && (
                <li role="presentation" className="label px-2.5 pt-2 pb-1">{o.group}</li>
              )}
              <li id={`${listId}-${i}`} role="option" data-value={o.value} aria-selected={i === selected}
                className={`cursor-pointer select-none px-2.5 py-1 ${i === active ? 'bg-accent/10' : ''} ${i === selected ? 'font-medium text-accent' : ''}`}
                onMouseEnter={() => setActive(i)} onClick={(e) => { e.preventDefault(); pick(i) }}>
                {o.label}
              </li>
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  )
}
