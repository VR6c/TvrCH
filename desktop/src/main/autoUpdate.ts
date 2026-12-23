/**
 * Silent auto-update from GitHub Releases (electron-updater).
 *
 * Windows only for now: macOS auto-install needs a signed and notarized app, so there the renderer's
 * update banner (backend update feed) stays the way users learn about a new version.
 */
import { autoUpdater } from 'electron-updater'

export function startAutoUpdate(opts: { packaged: boolean; platform?: NodeJS.Platform; log?: (m: string) => void }): boolean {
  if (!opts.packaged || (opts.platform ?? process.platform) !== 'win32') return false
  const log = opts.log ?? (() => undefined)
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('error', (e) => log(`auto-update failed: ${e?.message ?? e}`))
  autoUpdater.on('update-downloaded', (i) => log(`update ${i.version} downloaded; installs on quit`))
  autoUpdater.checkForUpdatesAndNotify().catch((e) => log(`auto-update check failed: ${e?.message ?? e}`))
  return true
}
