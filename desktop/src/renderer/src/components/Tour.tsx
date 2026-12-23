import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { placePopover, setTourDone, TOUR, type Rect } from '../tourSteps'

const anchorRect = (anchor: string | null): Rect | null => {
  if (!anchor) return null
  const el = document.querySelector<HTMLElement>(`[data-tour="${anchor}"]`)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

/** First-launch walkthrough: one card per step, pointing at the real control. Closing it (any way) remembers it was seen. */
export function Tour({ onClose }: { onClose(): void }): JSX.Element {
  const [step, setStep] = useState(0)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const [hole, setHole] = useState<Rect | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  const s = TOUR[step]
  const last = step === TOUR.length - 1

  const finish = (): void => { setTourDone(true); onClose() }

  useLayoutEffect(() => {
    const place = (): void => {
      const a = anchorRect(s.anchor)
      const box = card.current?.getBoundingClientRect()
      const size = box && box.width ? { width: box.width, height: box.height } : { width: 340, height: 190 }
      const p = placePopover(a, size, { width: window.innerWidth, height: window.innerHeight })
      setPos({ left: p.left, top: p.top })
      setHole(a && (a.width || a.height) ? a : null)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [step, s.anchor])

  useEffect(() => { next.current?.focus() }, [step])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.preventDefault(); finish() }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setStep((n) => Math.min(TOUR.length - 1, n + 1)) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); setStep((n) => Math.max(0, n - 1)) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/45" onClick={finish} aria-hidden="true" />
      {hole && <div data-testid="tour-highlight" className="absolute rounded-lg ring-2 ring-accent shadow-[0_0_0_9999px_rgb(0_0_0/0.0)] pointer-events-none" style={{ left: hole.left - 4, top: hole.top - 4, width: hole.width + 8, height: hole.height + 8 }} />}
      <div ref={card} role="dialog" aria-modal="true" aria-label="Welcome tour" aria-describedby="tour-body"
        className="absolute card !p-4 w-[340px] max-w-[calc(100vw-16px)] shadow-pop space-y-2" style={{ left: pos.left, top: pos.top }}>
        <div className="flex items-center gap-2">
          <div className="font-semibold flex-1">{s.title}</div>
          <span className="text-[11px] text-mute font-mono" aria-label={`Step ${step + 1} of ${TOUR.length}`}>{step + 1} / {TOUR.length}</span>
        </div>
        <p id="tour-body" className="text-sub leading-relaxed">{s.body}</p>
        <div className="flex items-center gap-2 pt-1">
          <button className="!py-0.5 text-mute" onClick={finish}>{last ? 'Close' : 'Skip tour'}</button>
          <div className="flex-1" />
          <button className="!py-0.5" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
          <button ref={next} className="primary !py-0.5" onClick={() => (last ? finish() : setStep(step + 1))}>{last ? 'Done' : 'Next'}</button>
        </div>
      </div>
    </div>
  )
}
