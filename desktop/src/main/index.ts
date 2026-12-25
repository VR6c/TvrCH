import { app, BrowserWindow, dialog, ipcMain, Notification, nativeImage, shell } from 'electron'
import { ChildProcess, spawn } from 'child_process'
import { randomBytes } from 'crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { createServer } from 'net'
import { basename, delimiter, dirname, join, resolve } from 'path'
import { startAutoUpdate } from './autoUpdate'
import * as midiSync from './midiSync'
import { ensureEnv, installStems, Runner, venvPython } from './setup'

interface SidecarInfo { baseUrl: string; token: string }

// First-run environment setup progress, polled by the renderer's start-up screen.
const setupLines: string[] = []
let setupPhase: 'idle' | 'running' | 'done' | 'error' = 'idle'
const logSetup = (l: string): void => { const t = l.trim(); if (t) { setupLines.push(t); if (setupLines.length > 300) setupLines.shift() } }

/** Run a command, streaming its output lines to the setup log. Resolves with the exit code and the last output. */
const run: Runner = (cmd, args, onLine) => new Promise((res) => {
  const p = spawn(cmd, args, { env: guiEnv() })
  let tail = ''
  const feed = (d: Buffer): void => {
    const s = d.toString()
    tail = (tail + s).slice(-600)
    s.split(/\r?\n/).forEach((l) => l.trim() && onLine(l))
  }
  p.stdout.on('data', feed)
  p.stderr.on('data', feed)
  p.on('error', (e) => res({ code: 1, tail: String(e.message) }))
  p.on('close', (code) => res({ code: code ?? 1, tail: tail.trim() }))
})

async function downloadFile(url: string, dest: string): Promise<void> {
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} from ${url}`)
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()))
}

/** A Finder-launched app does not inherit the shell PATH, so Homebrew's ffmpeg / rubberband would not be found. */
function guiEnv(): NodeJS.ProcessEnv {
  if (process.platform !== 'darwin') return process.env
  const extra = ['/opt/homebrew/bin', '/usr/local/bin']
  const have = (process.env.PATH ?? '').split(delimiter)
  return { ...process.env, PATH: [...extra.filter((d) => !have.includes(d)), ...have].join(delimiter) }
}

const backendDir = (): string => (app.isPackaged ? join(process.resourcesPath, 'backend') : resolve(app.getAppPath(), '..', 'backend'))
const venvDir = (): string => join(app.getPath('userData'), 'venv')

let sidecar: ChildProcess | null = null
let info: Promise<SidecarInfo> | null = null

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer()
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port
      srv.close(() => res(port))
    })
    srv.on('error', rej)
  })
}

async function waitHealthy(baseUrl: string, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await fetch(`${baseUrl}/healthz`)).ok) return
    } catch { /* not up yet */ }
    if (sidecar && sidecar.exitCode !== null) throw new Error(`sidecar exited with code ${sidecar.exitCode}`)
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('sidecar did not become healthy')
}

function startSidecar(): Promise<SidecarInfo> {
  // Dev escape hatch: point at an already-running backend.
  if (process.env.TVR_BASE_URL && process.env.TVR_TOKEN) {
    return Promise.resolve({ baseUrl: process.env.TVR_BASE_URL, token: process.env.TVR_TOKEN })
  }
  return (async () => {
    const backend = backendDir()
    let py: string
    if (app.isPackaged) {
      setupPhase = 'running'
      try {
        py = await ensureEnv({ userData: app.getPath('userData'), backendDir: backend, env: process.env, run, log: logSetup, download: process.platform === 'win32' ? downloadFile : undefined })
        setupPhase = 'done'
      } catch (e) {
        setupPhase = 'error'
        throw e
      }
    } else {
      py = process.env.TVR_PYTHON ?? venvPython(join(backend, '.venv'))
      if (!existsSync(py)) throw new Error(`Python not found at ${py}. Set TVR_PYTHON or create backend/.venv`)
    }
    const port = await freePort()
    const token = randomBytes(24).toString('base64url') // NFR-05: per-session token
    sidecar = spawn(py, ['-m', 'app'], {
      cwd: backend,
      env: {
        ...guiEnv(), TVR_PORT: String(port), TVR_TOKEN: token,
        // A packaged app must not write into its own bundle: keep projects and data in the user's folders.
        ...(app.isPackaged ? {
          TVR_PROJECTS_ROOT: process.env.TVR_PROJECTS_ROOT ?? join(app.getPath('documents'), 'TVR Mashup Studio', 'Projects'),
          TVR_DATA_DIR: process.env.TVR_DATA_DIR ?? join(app.getPath('userData'), 'data')
        } : {})
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    sidecar.stderr?.on('data', (d) => process.stderr.write(`[sidecar] ${d}`))
    sidecar.stdout?.on('data', (d) => process.stdout.write(`[sidecar] ${d}`))
    const baseUrl = `http://127.0.0.1:${port}`
    await waitHealthy(baseUrl)
    return { baseUrl, token }
  })()
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 640,
    backgroundColor: '#0e0f13',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

ipcMain.handle('sidecar:info', async () => {
  info ??= startSidecar()
  try {
    return { ok: true, ...(await info) }
  } catch (e) {
    info = null
    return { ok: false, error: String((e as Error).message) }
  }
})

ipcMain.handle('dialog:openAudio', async () => {
  const r = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'flac', 'm4a'] }]
  })
  return r.canceled ? [] : r.filePaths
})

let pickedMidi: string | null = null  // only a file the user just chose in the dialog can be read back
ipcMain.handle('dialog:openMidi', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'MIDI', extensions: ['mid', 'midi'] }] })
  pickedMidi = r.canceled ? null : r.filePaths[0]
  return pickedMidi
})

ipcMain.handle('midi:readPicked', (_e, path: string) => {
  if (!pickedMidi || path !== pickedMidi) throw new Error('choose the file with Import first')
  return readFileSync(pickedMidi).toString('base64')
})

ipcMain.handle('dialog:openFolder', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openDirectory'] })
  return r.canceled ? null : r.filePaths[0]
})

ipcMain.handle('dialog:saveBackup', async () => {
  const stamp = new Date().toISOString().slice(0, 10)
  const r = await dialog.showSaveDialog({
    title: 'Back up the library',
    defaultPath: join(app.getPath('documents'), `TVR-backup-${stamp}.zip`),
    filters: [{ name: 'Backup', extensions: ['zip'] }]
  })
  return r.canceled || !r.filePath ? null : r.filePath
})

ipcMain.handle('dialog:openBackup', async () => {
  const r = await dialog.showOpenDialog({ title: 'Restore a backup', properties: ['openFile'], filters: [{ name: 'Backup', extensions: ['zip'] }] })
  return r.canceled ? null : r.filePaths[0]
})

ipcMain.handle('app:version', () => app.getVersion())
ipcMain.handle('app:packaged', () => app.isPackaged)
ipcMain.handle('setup:status', () => ({ phase: setupPhase, lines: setupLines.slice(-10) }))

let installing = false
/** Optional torch + demucs install into the app's private environment (packaged builds only). */
ipcMain.handle('setup:installStems', async () => {
  if (!app.isPackaged) return { ok: false as const, error: 'Run: pip install -e ".[stems]" in backend/.venv' }
  if (installing) return { ok: false as const, error: 'An install is already running.' }
  installing = true
  setupPhase = 'running'
  try {
    await installStems({ py: venvPython(venvDir()), backendDir: backendDir(), run, log: logSetup })
    setupPhase = 'done'
    return { ok: true as const }
  } catch (e) {
    setupPhase = 'error'
    return { ok: false as const, error: String((e as Error).message) }
  } finally {
    installing = false
  }
})

// Only web links may leave the app: a feed or release note must not be able to open arbitrary schemes.
ipcMain.handle('shell:openExternal', (_e, url: unknown) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) return shell.openExternal(url)
})

/** Dock / taskbar progress and a badge with the number of running jobs. fraction null clears both. */
ipcMain.on('bg:progress', (e, fraction: number | null, active: number) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  win?.setProgressBar(fraction === null ? -1 : Math.min(1, Math.max(0, fraction)))
  if (process.platform === 'darwin') app.dock?.setBadge(active > 0 ? String(active) : '')
})

ipcMain.on('bg:notify', (e, title: unknown, body: unknown) => {
  if (!Notification.isSupported() || typeof title !== 'string' || typeof body !== 'string') return
  const n = new Notification({ title: title.slice(0, 120), body: body.slice(0, 300), silent: false })
  const win = BrowserWindow.fromWebContents(e.sender)
  n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus() } })
  n.show()
})

ipcMain.handle('shell:reveal', (_e, path: string) => shell.showItemInFolder(path))

// 1x1 transparent PNG: startDrag requires an icon on some platforms.
const dragIcon = nativeImage.createFromDataURL(
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
)

// Native drag-out so files can be dropped straight onto FL Studio's Playlist / Channel rack.
const isFile = (p: unknown): p is string => typeof p === 'string' && existsSync(p) && statSync(p).isFile()

ipcMain.on('drag:start', (e, path: unknown) => {
  if (isFile(path)) e.sender.startDrag({ file: path, icon: dragIcon })
})

const settingsFile = (): string => join(app.getPath('userData'), 'export-settings.json')
const loadExportDir = (): string | null => {
  try { return JSON.parse(readFileSync(settingsFile(), 'utf8')).exportDir ?? null } catch { return null }
}

/** Copy files into a folder FL Studio can browse. Asks for the folder once, then remembers it. */
ipcMain.handle('export:copy', async (_e, files: { src: string; name: string }[], chooseFolder: boolean) => {
  let dir = loadExportDir()
  if (!dir || chooseFolder || !existsSync(dir)) {
    const r = await dialog.showOpenDialog({
      title: 'Choose export folder (add it to FL Studio\'s browser)',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: join(app.getPath('documents'), 'Image-Line')
    })
    if (r.canceled || !r.filePaths[0]) return { ok: false as const, canceled: true }
    dir = r.filePaths[0]
    writeFileSync(settingsFile(), JSON.stringify({ exportDir: dir }))
  }
  mkdirSync(dir, { recursive: true })
  const written: string[] = []
  let skipped = 0
  for (const f of files) {
    const name = basename(String(f.name ?? ''))
    if (!isFile(f.src) || !name || name.startsWith('.')) { skipped++; continue } // basename: a name can't escape the folder
    const dest = join(dir, name)
    copyFileSync(f.src, dest)
    written.push(dest)
  }
  return { ok: true as const, dir, written, skipped }
})

/** Where the TVR Mashup Player plugin looks by default; keep in sync with plugin/src/bundle.rs `default_dir`. */
const pluginDir = (): string => join(app.getPath('documents'), 'TVR Mashup Studio', 'Plugin', 'current')

/**
 * Publish a rendered DAW bundle for the plugin. The plugin watches `project.json`, so it is copied
 * last and the whole folder is swapped in at once; the plugin never sees a half-written bundle.
 */
ipcMain.handle('plugin:send', (_e, projectJson: unknown) => {
  if (!isFile(projectJson) || basename(projectJson) !== 'project.json') {
    return { ok: false as const, error: 'Render a DAW bundle first (Export DAW bundle).' }
  }
  const src = dirname(projectJson)
  const stems = join(src, 'stems')
  if (!existsSync(stems) || !readdirSync(stems).some((f) => f.endsWith('.wav'))) {
    return { ok: false as const, error: 'The bundle has no stems.' }
  }
  const dest = pluginDir()
  const tmp = `${dest}.incoming`
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(tmp, { recursive: true })
  cpSync(stems, join(tmp, 'stems'), { recursive: true })
  copyFileSync(projectJson, join(tmp, 'project.json'))
  rmSync(dest, { recursive: true, force: true })
  renameSync(tmp, dest)
  return { ok: true as const, dir: dest }
})

ipcMain.handle('sync:ports', () => midiSync.listPorts())
ipcMain.handle('sync:open', (_e, name: string | null) => midiSync.open(name))
ipcMain.handle('sync:close', () => midiSync.close())
ipcMain.handle('sync:status', () => midiSync.status())
ipcMain.on('sync:transport', (_e, t: midiSync.Transport) => midiSync.transport(t))
ipcMain.on('sync:bpm', (_e, b: number) => midiSync.setBpm(b))

app.whenReady().then(() => {
  info = startSidecar()
  info.catch(() => undefined) // surfaced to the renderer through sidecar:info
  createWindow()
  startAutoUpdate({ packaged: app.isPackaged, log: (m) => console.log(`[updater] ${m}`) })
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

app.on('before-quit', () => { midiSync.close(); sidecar?.kill('SIGTERM') })
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
