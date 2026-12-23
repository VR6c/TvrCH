import { useEffect, useRef, useState } from 'react'
import { Jobs } from './components/Jobs'
import { ChordStudio } from './components/ChordStudio'
import { Library } from './components/Library'
import { Mashup } from './components/Mashup'
import { SettingsPanel } from './components/SettingsPanel'
import { ShortcutSheet } from './components/ShortcutSheet'
import { InterruptedBanner } from './components/InterruptedBanner'
import { ResizeHandle } from './components/ResizeHandle'
import { Tour } from './components/Tour'
import { UpdateBanner } from './components/UpdateBanner'
import { usePaneSize } from './paneSize'
import { tourDone } from './tourSteps'
import { typingTarget } from './shortcuts'
import { useBackgroundSignals } from './useBackgroundSignals'
import { TrackPanel } from './components/TrackPanel'
import { useStore } from './store'

type View = 'library' | 'track' | 'mashup' | 'chords'

const JOBS_ICON = 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'
const GEAR_ICON = 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'

const NAV: { id: View; label: string; icon: string }[] = [
  { id: 'library', label: 'Library', icon: 'M4 6h16M4 12h16M4 18h10' },
  { id: 'track', label: 'Track', icon: 'M3 12h3l2-6 4 12 3-9 2 3h4' },
  { id: 'mashup', label: 'Mashup', icon: 'M7 7a5 5 0 1 0 0 10M17 7a5 5 0 1 1 0 10' },
  { id: 'chords', label: 'Chords', icon: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z' }
]

function NavIcon({ d }: { d: string }): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

export default function App(): JSX.Element {
  const { selected, live, error, setError, jobs, tracks, ingestPaths } = useStore()
  useBackgroundSignals(jobs, tracks)
  const [view, setView] = useState<View>('track')
  const [jobsOpen, setJobsOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [tourOpen, setTourOpen] = useState(() => !tourDone())
  const lib = usePaneSize('tvr.libraryWidth', 256, 200, 480)
  const jobsPane = usePaneSize('tvr.jobsWidth', 360, 280, 720)
  const settingsPane = usePaneSize('tvr.settingsWidth', 420, 320, 760)
  const closeRef = useRef<HTMLButtonElement>(null)
  const active = jobs.filter((j) => ['queued', 'running'].includes(j.status)).length
  useEffect(() => {
    if (!jobsOpen && !settingsOpen) return
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { setJobsOpen(false); setSettingsOpen(false) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [jobsOpen, settingsOpen])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey && !typingTarget(e.target)) { e.preventDefault(); setHelpOpen((o) => !o) }
      else if (e.key === 'Escape') setHelpOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Cmd/Ctrl+O add audio, +1 Track, +2 Mashup, +3 Chords, +J jobs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      const k = e.key.toLowerCase()
      if (k === 'o') { e.preventDefault(); void window.tvr.openAudio().then((p) => ingestPaths(p)) }
      else if (k === '1') { e.preventDefault(); setView('track') }
      else if (k === '2') { e.preventDefault(); setView('mashup') }
      else if (k === '3') { e.preventDefault(); setView('chords') }
      else if (k === 'j') { e.preventDefault(); setJobsOpen((o) => !o) }
      else if (k === ',') { e.preventDefault(); setSettingsOpen((o) => !o) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ingestPaths])

  const noDrag = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

  // Below md only one pane shows at a time; from md up the library rail and main pane sit side by side.
  const pane = (v: View, desktop: string): string => `${view === v ? 'flex' : 'hidden'} ${desktop}`
  const showMain = view === 'track' || view === 'mashup' || view === 'chords'

  return (
    <div className="h-full grid grid-rows-[48px_1fr_auto] md:grid-rows-[48px_1fr] md:grid-cols-[var(--lib-w)_minmax(0,1fr)]" style={{ '--lib-w': `${lib.size}px` } as React.CSSProperties}>
      <header className="md:col-span-2 flex items-center gap-3 sm:gap-4 pl-[76px] pr-3 sm:pr-4 bg-panel/80 backdrop-blur border-b border-edge" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
        <div className="font-semibold tracking-tight whitespace-nowrap">TVR<span className="text-accent">·</span>Mashup <span className="hidden sm:inline text-mute font-normal">Studio</span></div>
        <nav aria-label="Workspace" className="hidden md:flex p-0.5 gap-0.5 rounded-lg bg-sunken" style={noDrag}>
          {(['track', 'mashup', 'chords'] as const).map((t) => (
            <button key={t} aria-pressed={view === t}
              data-tour={`nav-${t}`}
              className={`!border-transparent !shadow-none !py-0.5 !min-h-0 h-6 ${view === t ? '!bg-panel shadow-card font-medium' : '!bg-transparent text-sub'}`}
              onClick={() => setView(t)}>{t === 'track' ? 'Track' : t === 'mashup' ? 'Mashup' : 'Chords'}</button>
          ))}
        </nav>
        <div className="flex-1" />
        <button style={noDrag} data-tour="jobs" aria-haspopup="dialog" aria-expanded={jobsOpen} onClick={() => setJobsOpen(true)}
          className="!py-0.5 flex items-center gap-1.5 text-[12px]">
          <NavIcon d={JOBS_ICON} />
          <span>{active ? `${active} running` : 'Jobs'}</span>
        </button>
        <button style={noDrag} aria-haspopup="dialog" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={() => setHelpOpen(true)} className="!py-0.5 !px-2 font-semibold">?</button>
        <button style={noDrag} data-tour="settings" aria-haspopup="dialog" aria-label="Settings" title="Settings (⌘,)" onClick={() => setSettingsOpen(true)} className="!py-0.5 !px-1.5">
          <NavIcon d={GEAR_ICON} />
        </button>
        <span className={`w-2 h-2 rounded-full transition-colors ${live ? 'bg-ok pulse-live' : 'bg-hot'}`} role="img" aria-label={live ? 'Live progress connected' : 'Reconnecting'} title={live ? 'Live progress connected' : 'Reconnecting…'} />
      </header>

      <aside className={`${pane('library', 'md:flex')} relative flex-col min-h-0 overflow-hidden md:border-r border-edge bg-panel/50 md:row-start-2 md:col-start-1`} aria-label="Library" data-tour="library">
        <Library onPick={() => setView((v) => (v === 'library' ? 'track' : v))} />
        <div className="hidden md:block"><ResizeHandle edge="right" label="Resize library" value={lib.size} min={200} max={480} onChange={lib.setSize} onReset={lib.reset} /></div>
      </aside>

      <main className={`${showMain ? 'block' : 'hidden'} md:block md:row-start-2 md:col-start-2 min-h-0 min-w-0 overflow-y-auto p-3 sm:p-5 xl:p-6 relative`}>
        <UpdateBanner />
        <InterruptedBanner />
        {error && (
          <div role="alert" className="anim-drop mb-3 card !border-hot/40 !bg-hot/5 text-hot flex items-start gap-3">
            <span className="flex-1 break-words select-text">{error}</span>
            <button className="!py-0" onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}
        <div key={view} className="anim-rise mx-auto max-w-[1100px] 2xl:max-w-[1320px]">
          {view === 'chords' ? <ChordStudio projectId={selected?.project_id ?? 'default'} name={selected?.title ?? 'chords'} /> : view !== 'mashup' ? (
            selected ? <TrackPanel key={selected.track_id} track={selected} /> : (
              <div className="text-mute text-center mt-24">
                <div className="text-ink font-medium mb-1">No track selected</div>
                Select or add a track to begin.
              </div>
            )
          ) : <Mashup />}
        </div>
      </main>

      {jobsOpen && (
        <div className="fixed inset-0 z-50">
          <div className="anim-fade absolute inset-0 bg-black/30" onClick={() => setJobsOpen(false)} aria-hidden="true" />
          <aside role="dialog" aria-modal="true" aria-label="Jobs" style={{ '--drawer-w': `${jobsPane.size}px` } as React.CSSProperties} className="anim-drawer absolute right-0 top-0 bottom-0 w-full sm:w-[var(--drawer-w)] max-w-full flex flex-col bg-bg border-l border-edge shadow-pop">
            <div className="hidden sm:block"><ResizeHandle edge="left" label="Resize jobs panel" value={jobsPane.size} min={280} max={720} onChange={jobsPane.setSize} onReset={jobsPane.reset} /></div>
            <div className="flex items-center px-4 py-3 border-b border-edge">
              <div className="label flex-1">Jobs{active ? ` · ${active} running` : ''}</div>
              <button ref={closeRef} className="!py-0" onClick={() => setJobsOpen(false)} aria-label="Close jobs">Close</button>
            </div>
            <div className="flex-1 min-h-0"><Jobs /></div>
          </aside>
        </div>
      )}

      {tourOpen && <Tour onClose={() => setTourOpen(false)} />}
      {helpOpen && <ShortcutSheet onClose={() => setHelpOpen(false)} />}

      {settingsOpen && (
        <div className="fixed inset-0 z-50">
          <div className="anim-fade absolute inset-0 bg-black/30" onClick={() => setSettingsOpen(false)} aria-hidden="true" />
          <aside role="dialog" aria-modal="true" aria-label="Settings" style={{ '--drawer-w': `${settingsPane.size}px` } as React.CSSProperties} className="anim-drawer absolute right-0 top-0 bottom-0 w-full sm:w-[var(--drawer-w)] max-w-full flex flex-col bg-bg border-l border-edge shadow-pop">
            <div className="hidden sm:block"><ResizeHandle edge="left" label="Resize settings panel" value={settingsPane.size} min={320} max={760} onChange={settingsPane.setSize} onReset={settingsPane.reset} /></div>
            <div className="flex items-center px-4 py-3 border-b border-edge">
              <div className="label flex-1">Settings</div>
              <button ref={closeRef} className="!py-0" onClick={() => setSettingsOpen(false)} aria-label="Close settings">Close</button>
            </div>
            <div className="flex-1 min-h-0"><SettingsPanel onShowTour={() => { setSettingsOpen(false); setTourOpen(true) }} /></div>
          </aside>
        </div>
      )}

      <nav aria-label="Sections" className="md:hidden grid grid-cols-4 border-t border-edge bg-panel pb-[env(safe-area-inset-bottom)]">
        {NAV.map((n) => (
          <button key={n.id} aria-current={view === n.id ? 'page' : undefined} onClick={() => setView(n.id)}
            className={`!rounded-none !border-0 !shadow-none !bg-transparent flex flex-col items-center gap-0.5 !py-2 text-[11px] ${view === n.id ? 'text-accent font-medium' : 'text-mute'}`}>
            <NavIcon d={n.icon} />
            {n.label}
          </button>
        ))}
        <button onClick={() => setJobsOpen(true)} aria-haspopup="dialog"
          className="!rounded-none !border-0 !shadow-none !bg-transparent flex flex-col items-center gap-0.5 !py-2 text-[11px] text-mute">
          <NavIcon d={JOBS_ICON} />
          Jobs{active > 0 && <span className="sr-only"> ({active} running)</span>}
        </button>
      </nav>
    </div>
  )
}
