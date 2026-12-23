export interface MinimapRegion { start: number; len: number }

interface Props {
  lanes: MinimapRegion[][]
  colors: string[]
  markers: number[]
  totalBars: number
  view: { start: number; size: number }
  onSeek(frac: number): void
}

/** Whole-arrangement overview. Click or drag to move the zoomed timeline's visible window. */
export function TimelineMinimap({ lanes, colors, markers, totalBars, view, onSeek }: Props): JSX.Element {
  const frac = (e: React.PointerEvent): number => {
    const r = e.currentTarget.getBoundingClientRect()
    return r.width ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0
  }
  const pct = (bars: number): string => `${(bars / totalBars) * 100}%`
  return (
    <div role="group" aria-label="Timeline overview" className="relative h-8 rounded border border-edge bg-bg cursor-pointer touch-none select-none overflow-hidden"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); onSeek(frac(e)) }}
      onPointerMove={(e) => { if (e.buttons === 1) onSeek(frac(e)) }}>
      {lanes.map((regions, i) => (
        <div key={i} className="absolute left-0 right-0" style={{ top: `${(i / lanes.length) * 100}%`, height: `${100 / lanes.length}%` }}>
          {regions.map((r, k) => (
            <div key={k} className="absolute top-[2px] bottom-[2px] rounded-sm" style={{ left: pct(r.start - 1), width: pct(r.len), background: colors[i] + '99' }} />
          ))}
        </div>
      ))}
      {markers.map((m, i) => <div key={i} className="absolute top-0 bottom-0 w-px bg-hot/70" style={{ left: pct(m - 1) }} />)}
      {view.size < 0.999 && (
        <div aria-label="Visible area" className="absolute top-0 bottom-0 border-2 border-accent bg-accent/10 rounded-sm pointer-events-none"
          style={{ left: `${view.start * 100}%`, width: `${view.size * 100}%` }} />
      )}
    </div>
  )
}
