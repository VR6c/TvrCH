import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('tvr', {
  sidecarInfo: () => ipcRenderer.invoke('sidecar:info'),
  openAudio: (): Promise<string[]> => ipcRenderer.invoke('dialog:openAudio'),
  readPickedMidi: (path: string): Promise<string> => ipcRenderer.invoke('midi:readPicked', path),
  openMidi: (): Promise<string | null> => ipcRenderer.invoke('dialog:openMidi'),
  openFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFolder'),
  saveBackupPath: (): Promise<string | null> => ipcRenderer.invoke('dialog:saveBackup'),
  openBackupPath: (): Promise<string | null> => ipcRenderer.invoke('dialog:openBackup'),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  isPackaged: (): Promise<boolean> => ipcRenderer.invoke('app:packaged'),
  setupStatus: (): Promise<{ phase: 'idle' | 'running' | 'done' | 'error'; lines: string[] }> => ipcRenderer.invoke('setup:status'),
  installStems: (): Promise<{ ok: true } | { ok: false; error: string }> => ipcRenderer.invoke('setup:installStems'),
  appVersion: (): Promise<string> => ipcRenderer.invoke('app:version'),
  setProgress: (fraction: number | null, active: number) => ipcRenderer.send('bg:progress', fraction, active),
  notify: (title: string, body: string) => ipcRenderer.send('bg:notify', title, body),
  pathForFile: (f: File): string => webUtils.getPathForFile(f),
  reveal: (p: string) => ipcRenderer.invoke('shell:reveal', p),
  startDrag: (p: string) => ipcRenderer.send('drag:start', p),
  exportFiles: (files: { src: string; name: string }[], chooseFolder = false) =>
    ipcRenderer.invoke('export:copy', files, chooseFolder),
  sendToPlugin: (projectJson: string) => ipcRenderer.invoke('plugin:send', projectJson),
  sync: {
    ports: (): Promise<string[]> => ipcRenderer.invoke('sync:ports'),
    open: (name: string | null) => ipcRenderer.invoke('sync:open', name),
    close: (): Promise<void> => ipcRenderer.invoke('sync:close'),
    status: () => ipcRenderer.invoke('sync:status'),
    transport: (t: unknown) => ipcRenderer.send('sync:transport', t),
    setBpm: (b: number) => ipcRenderer.send('sync:bpm', b)
  }
})
