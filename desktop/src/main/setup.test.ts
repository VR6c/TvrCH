import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureEnv, findPython, installStems, isSupported, parsePythonVersion, pipArgs, pythonCandidates, pythonInstallerUrl, Runner, SetupError, venvPython } from './setup'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tvr-setup-'))
  mkdirSync(join(dir, 'backend'))
  writeFileSync(join(dir, 'backend', 'pyproject.toml'), '[project]\nname = "x"\nversion = "1.2.3"\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Fake runner: records calls and, like `python -m venv`, creates the interpreter file. */
function fake(opts: { version?: string; failOn?: string } = {}) {
  const calls: { cmd: string; args: string[] }[] = []
  const run: Runner = async (cmd, args, onLine) => {
    calls.push({ cmd, args })
    if (opts.failOn && args.includes(opts.failOn)) return { code: 1, tail: `${opts.failOn} exploded` }
    if (args[0] === '--version') { onLine(opts.version ?? 'Python 3.12.4'); return { code: 0, tail: '' } }
    if (args[0] === '-m' && args[1] === 'venv') {
      mkdirSync(join(args[2], 'bin'), { recursive: true })
      writeFileSync(join(args[2], 'bin', 'python'), '')
    }
    onLine(`ran ${args.slice(0, 3).join(' ')}`)
    return { code: 0, tail: '' }
  }
  return { run, calls }
}
const opts = (run: Runner, extra: object = {}) => ({
  userData: join(dir, 'ud'), backendDir: join(dir, 'backend'), env: {}, run, log: () => undefined, platform: 'darwin' as const,
  candidates: ['/fake/python3.12'], ...extra
})
const withFakePython = () => { const p = join(dir, 'python3.12'); writeFileSync(p, ''); return p }

describe('python discovery', () => {
  it('parses and compares versions', () => {
    expect(parsePythonVersion('Python 3.11.9')).toEqual([3, 11])
    expect(parsePythonVersion('nope')).toBeNull()
    expect([[3, 10], [3, 11], [3, 14], [4, 0]].map((v) => isSupported(v as [number, number]))).toEqual([false, true, true, true])
    expect(isSupported(null)).toBe(false)
  })
  it('puts TVR_PYTHON first, then Homebrew and system locations, newest python first', () => {
    const c = pythonCandidates({ TVR_PYTHON: '/mine/python' }, 'darwin')
    expect(c[0]).toBe('/mine/python')
    expect(c.indexOf(join('/opt/homebrew/bin', 'python3.13'))).toBeLessThan(c.indexOf(join('/opt/homebrew/bin', 'python3.11')))
    expect(c).toContain(join('/usr/local/bin', 'python3'))
    expect(pythonCandidates({}, 'darwin')[0]).toBe(join('/opt/homebrew/bin', 'python3.13'))
  })
  it('on Windows looks in the python.org install folders, not Unix paths', () => {
    const c = pythonCandidates({ TVR_PYTHON: 'C:\\mine\\python.exe', LOCALAPPDATA: '/u/AppData/Local' }, 'win32')
    expect(c[0]).toBe('C:\\mine\\python.exe')
    expect(c[1]).toBe(join('/u/AppData/Local', 'Programs', 'Python', 'Python313', 'python.exe'))
    expect(c.some((x) => x.includes('homebrew'))).toBe(false)
  })
  it('on Windows also tries the py launcher and PATH, and runs bare names without a file check', async () => {
    const c = pythonCandidates({}, 'win32')
    expect(c.slice(-2)).toEqual(['py', 'python'])
    expect(await findPython(['py'], async (_c, _a, onLine) => { onLine('Python 3.12.1'); return { code: 0, tail: '' } })).toBe('py')
  })
  it('on Windows with no Python, downloads and silently installs one, then builds the venv with it', async () => {
    const ud = join(dir, 'ud'), own = join(ud, 'python', 'python.exe')
    const calls: string[][] = []
    const run: Runner = async (cmd, args, onLine) => {
      calls.push([cmd, ...args])
      if (cmd.endsWith('python-installer.exe')) { mkdirSync(join(ud, 'python'), { recursive: true }); writeFileSync(own, '') }
      if (args[0] === '--version') { onLine('Python 3.12.8'); return { code: 0, tail: '' } }
      if (args[1] === 'venv') { mkdirSync(join(args[2], 'Scripts'), { recursive: true }); writeFileSync(join(args[2], 'Scripts', 'python.exe'), '') }
      return { code: 0, tail: '' }
    }
    const urls: string[] = []
    await ensureEnv(opts(run, { platform: 'win32', candidates: [], download: async (u: string, d: string) => { urls.push(u); writeFileSync(d, '') } }))
    expect(urls).toEqual([pythonInstallerUrl()])
    expect(calls.find((c) => c[0].endsWith('python-installer.exe'))).toContain(`TargetDir=${join(ud, 'python')}`)
    expect(calls.some((c) => c[0] === own && c[1] === '-m' && c[2] === 'venv')).toBe(true)
  })
  it('reports a failed Python download with the manual fallback', async () => {
    const download = async () => { throw new Error('offline') }
    await expect(ensureEnv(opts(fake().run, { platform: 'win32', candidates: [], download }))).rejects.toThrow(/offline[\s\S]*python\.org/)
  })
  it('names the right way to install Python per platform', async () => {
    await expect(ensureEnv(opts(fake().run, { platform: 'win32', candidates: [] }))).rejects.toThrow(/python\.org/)
  })
  it('skips missing and too-old interpreters', async () => {
    const old = join(dir, 'old'), good = join(dir, 'good'), gone = join(dir, 'gone')
    writeFileSync(old, ''); writeFileSync(good, '')
    const run: Runner = async (cmd, _a, onLine) => { onLine(cmd === old ? 'Python 3.9.1' : 'Python 3.12.0'); return { code: 0, tail: '' } }
    expect(await findPython([gone, old, good], run)).toBe(good)
    expect(await findPython([gone, old], run)).toBeNull()
  })
  it('skips an interpreter that fails to run', async () => {
    const bad = join(dir, 'bad'); writeFileSync(bad, '')
    expect(await findPython([bad], async () => ({ code: 1, tail: 'Python 3.12.0' }))).toBeNull()
  })
  it('builds platform paths and pip commands', () => {
    expect(venvPython('/v', 'darwin')).toBe(join('/v', 'bin', 'python'))
    expect(venvPython('C:\\v', 'win32')).toMatch(/Scripts[\\/]python\.exe$/)
    expect(pipArgs('/b', ['analysis', 'stems']).slice(-1)).toEqual(['/b[analysis,stems]'])
    expect(pipArgs('/b', []).slice(-1)).toEqual(['/b'])
  })
})

describe('ensureEnv', () => {
  it('creates the venv and installs the backend on first launch, then remembers', async () => {
    withFakePython()
    const f = fake()
    const log: string[] = []
    const py = await ensureEnv(opts(f.run, { log: (l: string) => log.push(l), candidates: [join(dir, 'python3.12')] }))
    expect(py).toBe(join(dir, 'ud', 'venv', 'bin', 'python'))
    expect(f.calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['--version', '-m venv', '-m pip'])
    expect(f.calls[2].cmd).toBe(py) // installs with the venv's own pip
    expect(f.calls[2].args.at(-1)).toBe(`${join(dir, 'backend')}[analysis]`)
    expect(log.some((l) => /Creating a private Python environment/.test(l)) && log.some((l) => /Installing audio libraries/.test(l))).toBe(true)
    expect(existsSync(join(dir, 'ud', 'venv', '.ready-1.2.3'))).toBe(true)
    const again = fake()
    expect(await ensureEnv(opts(again.run))).toBe(py)
    expect(again.calls).toEqual([]) // second launch does nothing
  })

  it('reinstalls when the backend version changes, without recreating the venv', async () => {
    withFakePython()
    const cands = { candidates: [join(dir, 'python3.12')] }
    await ensureEnv(opts(fake().run, cands))
    writeFileSync(join(dir, 'backend', 'pyproject.toml'), '[project]\nversion = "1.3.0"\n')
    const f = fake()
    await ensureEnv(opts(f.run, cands))
    expect(f.calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['-m pip']) // upgrade in place
    expect(existsSync(join(dir, 'ud', 'venv', '.ready-1.3.0'))).toBe(true)
  })

  it('uses TVR_PYTHON untouched when it exists', async () => {
    const mine = join(dir, 'mine'); writeFileSync(mine, '')
    const f = fake()
    expect(await ensureEnv(opts(f.run, { env: { TVR_PYTHON: mine } }))).toBe(mine)
    expect(f.calls).toEqual([])
  })

  it('explains what to install when no suitable Python exists', async () => {
    await expect(ensureEnv(opts(fake().run))).rejects.toThrow(/Python 3\.11 or newer is required.*brew install/)
    withFakePython()
    await expect(ensureEnv(opts(fake({ version: 'Python 3.9.6' }).run, { candidates: [join(dir, 'python3.12')] }))).rejects.toBeInstanceOf(SetupError)
  })

  it('reports a failed venv or install, and does not mark the environment ready', async () => {
    withFakePython()
    const cands = { candidates: [join(dir, 'python3.12')] }
    await expect(ensureEnv(opts(fake({ failOn: 'venv' }).run, cands))).rejects.toThrow(/Could not create.*venv exploded/)
    await expect(ensureEnv(opts(fake({ failOn: 'pip' }).run, cands))).rejects.toThrow(/Installing the audio libraries failed.*pip exploded/)
    expect(existsSync(join(dir, 'ud', 'venv', '.ready-1.2.3'))).toBe(false)
    const f = fake() // a half-built venv from the failed attempt is reused, not recreated
    await ensureEnv(opts(f.run, cands))
    expect(f.calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['-m pip'])
  })
})

describe('installStems', () => {
  it('installs the stems extra with the venv python', async () => {
    const f = fake()
    await installStems({ py: '/v/bin/python', backendDir: '/b', run: f.run, log: () => undefined })
    expect(f.calls[0].cmd).toBe('/v/bin/python')
    expect(f.calls[0].args.at(-1)).toBe('/b[analysis,stems]')
  })
  it('surfaces a failure', async () => {
    await expect(installStems({ py: '/v/bin/python', backendDir: '/b', run: fake({ failOn: 'pip' }).run, log: () => undefined })).rejects.toThrow(/stem separation failed/)
  })
})
