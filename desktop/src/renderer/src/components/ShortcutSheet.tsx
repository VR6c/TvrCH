import { useEffect, useRef } from 'react'
import { shortcuts } from '../shortcuts'

export function ShortcutSheet({ onClose }: { onClose(): void }): JSX.Element {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => close.current?.focus(), [])
  const groups = shortcuts().reduce<Record<string, ReturnType<typeof shortcuts>>>((acc, s) => ((acc[s.scope] ??= []).push(s), acc), {})
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="anim-fade absolute inset-0 bg-black/30" onClick={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" className="anim-drop relative card !p-0 w-full max-w-md max-h-full overflow-y-auto shadow-pop">
        <div className="flex items-center px-4 py-3 border-b border-edge">
          <div className="label flex-1">Keyboard shortcuts</div>
          <button ref={close} className="!py-0" onClick={onClose} aria-label="Close shortcuts">Close</button>
        </div>
        <div className="p-4 space-y-4">
          {Object.entries(groups).map(([scope, list]) => (
            <section key={scope}>
              <div className="label mb-1.5">{scope}</div>
              <ul className="space-y-1">
                {list.map((s) => (
                  <li key={s.keys + s.action} className="flex items-center gap-3">
                    <kbd className="font-mono text-[12px] bg-sunken border border-edge rounded px-1.5 py-0.5 min-w-[3.5rem] text-center">{s.keys}</kbd>
                    <span>{s.action}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
