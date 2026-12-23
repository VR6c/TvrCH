import { ChordImportPanel } from './ChordImportPanel'

export function ChordStudio({ projectId, name }: { projectId: string; name: string }): JSX.Element {
  return (
    <div className="card space-y-3">
      <div className="label">Chords · import a MIDI file, analyze it, generate in a style</div>
      <ChordImportPanel projectId={projectId} name={name} />
    </div>
  )
}
