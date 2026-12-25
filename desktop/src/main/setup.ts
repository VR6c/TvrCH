/**
 * First-run Python environment for the packaged app.
 *
 * The .app ships the backend source but not Python itself. On first launch we create a private virtualenv in the
 * user data folder and install the backend's dependencies into it. Stem separation (torch + demucs, several GB)
 * is a separate, optional install. All process spawning goes through an injected runner so the flow is testable.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, isAbsolute, join } from 'path'

export type Runner = (cmd: string, args: string[], onLine: (line: string) => void) => Promise<{ code: number; tail: string }>

export const MIN_PYTHON: [number, number] = [3, 11]

export function parsePythonVersion(text: string): [number, number] | null {
  const m = /Python (\d+)\.(\d+)/.exec(text)
  return m ? [+m[1], +m[2]] : null
}

export const isSupported = (v: [number, number] | null): boolean =>
  !!v && (v[0] > MIN_PYTHON[0] || (v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1]))

/** Where a GUI app (which does not inherit the shell PATH) should look for Python, newest first. */
export function pythonCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const mine = env.TVR_PYTHON ? [env.TVR_PYTHON] : []
  if (platform === 'win32') {
    // The python.org installer's default locations. The WindowsApps "python.exe" is a Store stub, so it is skipped.
    const roots = [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Python'), env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean) as string[]
    // Bare names last: the `py` launcher and anything on PATH (a Store stub fails `--version` and is skipped).
    return [...mine, ...roots.flatMap((r) => ['313', '312', '311'].map((v) => join(r, `Python${v}`, 'python.exe'))), 'py', 'python']
  }
  const names = ['python3.13', 'python3.12', 'python3.11', 'python3']
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', '/Library/Frameworks/Python.framework/Versions/Current/bin', '/usr/bin']
  return [...mine, ...dirs.flatMap((d) => names.map((n) => join(d, n)))]
}

const installHint = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? 'for example from python.org, tick "Add python.exe to PATH"' : 'for example: brew install python@3.12'

export async function findPython(candidates: string[], run: Runner, exists: (p: string) => boolean = existsSync): Promise<string | null> {
  for (const c of candidates) {
    if (isAbsolute(c) && !exists(c)) continue
    let out = ''
    const r = await run(c, ['--version'], (l) => { out += l })
    if (r.code === 0 && isSupported(parsePythonVersion(out || r.tail))) return c
  }
  return null
}

export const PYTHON_VERSION = '3.12.8'
export const pythonInstallerUrl = (arch: string = process.arch): string =>
  `https://www.python.org/ftp/python/${PYTHON_VERSION}/python-${PYTHON_VERSION}-${arch === 'arm64' ? 'arm64' : 'amd64'}.exe`

export const venvPython = (venvDir: string, platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python')

export const pipArgs = (backendDir: string, extras: string[]): string[] =>
  ['-m', 'pip', 'install', '--disable-pip-version-check', `${backendDir}${extras.length ? `[${extras.join(',')}]` : ''}`]

export const backendVersion = (backendDir: string): string => {
  try { return /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(join(backendDir, 'pyproject.toml'), 'utf8'))?.[1] ?? '0' } catch { return '0' }
}

export class SetupError extends Error {}

export interface SetupOptions {
  userData: string
  backendDir: string
  env: NodeJS.ProcessEnv
  run: Runner
  log: (line: string) => void
  platform?: NodeJS.Platform
  candidates?: string[]
  /** Windows only: fetches a URL to a file. When set, a missing Python is installed instead of reported. */
  download?: (url: string, dest: string) => Promise<void>
}

const marker = (venv: string, name: string): string => join(venv, name)

/** Windows: download the python.org installer and run it per-user and silent (no admin, no PATH changes). */
async function installPython(o: SetupOptions, target: string): Promise<void> {
  const exe = join(o.userData, 'python-installer.exe')
  mkdirSync(o.userData, { recursive: true })
  o.log(`Python was not found. Downloading Python ${PYTHON_VERSION}…`)
  try { await o.download!(pythonInstallerUrl(), exe) } catch (e) {
    throw new SetupError(`Could not download Python: ${(e as Error).message}. Install it manually (${installHint('win32')}) and reopen the app.`)
  }
  o.log('Installing Python (one-time)…')
  const r = await o.run(exe, ['/quiet', 'InstallAllUsers=0', 'PrependPath=0', 'Include_launcher=0', 'Include_test=0', 'Include_doc=0', 'Shortcuts=0', `TargetDir=${dirname(target)}`], o.log)
  if (r.code !== 0) throw new SetupError(`Installing Python failed: ${r.tail}`)
}

/** Returns the interpreter that should run the backend, creating and populating the venv on the first launch. */
export async function ensureEnv(o: SetupOptions): Promise<string> {
  if (o.env.TVR_PYTHON && existsSync(o.env.TVR_PYTHON)) return o.env.TVR_PYTHON
  const venv = join(o.userData, 'venv')
  const py = venvPython(venv, o.platform)
  const ready = marker(venv, `.ready-${backendVersion(o.backendDir)}`)
  if (existsSync(py) && existsSync(ready)) return py

  if (!existsSync(py)) {
    const platform = o.platform ?? process.platform
    const own = join(o.userData, 'python', 'python.exe') // where installPython puts it
    const cands = [...(o.candidates ?? pythonCandidates(o.env, o.platform)), ...(platform === 'win32' ? [own] : [])]
    let sys = await findPython(cands, o.run)
    if (!sys && platform === 'win32' && o.download) {
      await installPython(o, own)
      sys = await findPython([own], o.run)
    }
    if (!sys) {
      throw new SetupError(`Python ${MIN_PYTHON.join('.')} or newer is required. Install it (${installHint(o.platform ?? process.platform)}) and reopen the app.`)
    }
    o.log(`Creating a private Python environment with ${sys}…`)
    mkdirSync(dirname(venv), { recursive: true })
    const v = await o.run(sys, ['-m', 'venv', venv], o.log)
    if (v.code !== 0) throw new SetupError(`Could not create the Python environment: ${v.tail}`)
  }
  o.log('Installing audio libraries (one-time, a few minutes)…')
  const p = await o.run(py, pipArgs(o.backendDir, ['analysis']), o.log)
  if (p.code !== 0) throw new SetupError(`Installing the audio libraries failed: ${p.tail}`)
  writeFileSync(ready, new Date().toISOString())
  return py
}

/** Optional: torch + demucs for real stem separation. */
export async function installStems(o: Pick<SetupOptions, 'backendDir' | 'run' | 'log'> & { py: string }): Promise<void> {
  o.log('Installing stem separation (torch + demucs, this is large and can take a while)…')
  const r = await o.run(o.py, pipArgs(o.backendDir, ['analysis', 'stems']), o.log)
  if (r.code !== 0) throw new SetupError(`Installing stem separation failed: ${r.tail}`)
}
