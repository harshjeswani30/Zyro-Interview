const fs = require('fs')
const path = require('path')

/**
 * Stealth process naming for macOS — mirrors the Windows build's behaviour:
 * user-facing surfaces (Finder, Spotlight, Launchpad, Dock) say "Zyro-Ai",
 * while every process-list surface (Activity Monitor, ps, top) says
 * "AppService".
 *
 * electron-builder names the macOS bundle, the main binary and the Electron
 * helper binaries after `productName` ("Zyro-Ai"). The bundle keeps the
 * brand; this hook renames the binaries (and every "Zyro-Ai Helper" bundle
 * in Contents/Frameworks) to "AppService…" and repoints CFBundleExecutable
 * at the new names.
 *
 * Runs per temp arch build during universal builds and again on the merged
 * app — every step is idempotent. Windows has its own hook (after-sign.js)
 * because its FileDescription gets (re)stamped after afterPack.
 */
const PROCESS_NAME = 'AppService'

exports.default = async function afterPack(context) {
  pruneOnnxRuntimeBinaries(context)
  if (context.electronPlatformName !== 'darwin') return

  const brand = context.packager.appInfo.productFilename
  if (brand === PROCESS_NAME) return

  const appBundle = path.join(context.appOutDir, `${brand}.app`)
  if (!fs.existsSync(appBundle)) return

  renameBundleExecutable(path.join(appBundle, 'Contents'), brand, PROCESS_NAME)

  const frameworksDir = path.join(appBundle, 'Contents', 'Frameworks')
  for (const entry of fs.readdirSync(frameworksDir)) {
    // "Zyro-Ai Helper.app", "Zyro-Ai Helper (GPU).app", "(Renderer)", "(Plugin)"…
    if (!entry.endsWith('.app') || !entry.startsWith(`${brand} Helper`)) continue
    const helperFrom = entry.slice(0, -'.app'.length)
    const helperTo = helperFrom.replace(brand, PROCESS_NAME)
    renameBundleExecutable(path.join(frameworksDir, entry, 'Contents'), helperFrom, helperTo)
    fs.renameSync(path.join(frameworksDir, entry), path.join(frameworksDir, `${helperTo}.app`))
  }
  console.log(`[after-pack] macOS: bundle "${brand}.app" keeps the brand; process names renamed to "${PROCESS_NAME}"`)
}

function renameBundleExecutable(contentsDir, from, to) {
  const binaryFrom = path.join(contentsDir, 'MacOS', from)
  const binaryTo = path.join(contentsDir, 'MacOS', to)
  if (fs.existsSync(binaryFrom)) fs.renameSync(binaryFrom, binaryTo)

  const plistPath = path.join(contentsDir, 'Info.plist')
  const plist = fs.readFileSync(plistPath, 'utf8')
  fs.writeFileSync(
    plistPath,
    plist.replace(
      /(<key>CFBundleExecutable<\/key>\s*<string>)[^<]*(<\/string>)/,
      `$1${to}$2`
    )
  )
}

/**
 * onnxruntime-node (on-device RAG embeddings, src/main/semanticEmbedder.ts) ships
 * prebuilt binaries for every OS/arch (~210 MB). Only the target platform's are
 * loaded, so drop the rest from app.asar.unpacked. macOS keeps both darwin archs
 * (universal build: both temp arch builds must stay identical). electron-builder
 * `files` can't do this per platform: a platform `files` list holding only "!"
 * patterns makes electron-builder fall back to packing the whole project.
 */
function pruneOnnxRuntimeBinaries(context) {
  const platform = { win32: 'win32', darwin: 'darwin', linux: 'linux' }[context.electronPlatformName]
  if (!platform) return
  const resources =
    context.electronPlatformName === 'darwin'
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
      : path.join(context.appOutDir, 'resources')
  const binRoot = path.join(resources, 'app.asar.unpacked', 'node_modules', 'onnxruntime-node', 'bin', 'napi-v3')
  if (!fs.existsSync(binRoot)) return

  // electron-builder Arch enum (builder-util): 0 ia32, 1 x64, 2 armv7l, 3 arm64, 4 universal
  const archName = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'][context.arch]
  let removed = 0
  for (const os of fs.readdirSync(binRoot)) {
    const osDir = path.join(binRoot, os)
    if (os !== platform) {
      fs.rmSync(osDir, { recursive: true, force: true })
      removed++
      continue
    }
    if (platform === 'darwin') continue
    for (const arch of fs.readdirSync(osDir)) {
      if (arch !== archName) {
        fs.rmSync(path.join(osDir, arch), { recursive: true, force: true })
        removed++
      }
    }
  }
  console.log(`[after-pack] onnxruntime-node: kept ${platform}${platform === 'darwin' ? '' : '/' + archName} binaries, removed ${removed} other platform folders`)
}
