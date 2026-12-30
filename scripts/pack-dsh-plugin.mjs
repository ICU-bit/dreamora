#!/usr/bin/env node
/**
 * Build and pack @dreamora/dsh-plugin into a release-ready tarball with a fixed asset filename.
 *
 * Outputs into <repo>/artifacts/ (override with `--dest <dir>`):
 *   - dreamora-dsh-plugin-<version>.tgz  (raw pnpm pack output)
 *   - dreamora-dsh-plugin.tgz            (fixed filename required by dshmarket latest/download updates)
 *
 * Safeguards:
 *   - Forces manage-package-manager-versions=false and package-manager-strict=false so pnpm 12
 *     never downloads itself into the lockfile or prepends @pnpm/exe blocks.
 *   - Asserts pnpm-lock.yaml SHA-256 is byte-identical before and after packing.
 *   - Refuses prerelease package versions (dshmarket's /releases/latest updater expects X.Y.Z).
 *
 * Usage:
 *   pnpm run pack:plugin
 *   node scripts/pack-dsh-plugin.mjs --dest <dir> --skip-build
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildWorkspace, runPnpm, REPO_ROOT } from './build-workspace.mjs'

const PKG_DIR = path.join(REPO_ROOT, 'packages', 'dsh-plugin')
const LOCK_PATH = path.join(REPO_ROOT, 'pnpm-lock.yaml')

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const argv = process.argv.slice(2)
const skipBuild = argv.includes('--skip-build')
const destIdx = argv.indexOf('--dest')
const destDir = path.resolve(REPO_ROOT, destIdx !== -1 && argv[destIdx + 1] ? argv[destIdx + 1] : 'artifacts')

const pkg = JSON.parse(readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8'))
assert.match(pkg.version, /^\d+\.\d+\.\d+$/u, `pack:plugin requires a plain X.Y.Z version (got ${pkg.version}); dshmarket /releases/latest updates reject prerelease tags`)

const lockHashBefore = sha256File(LOCK_PATH)

if (!skipBuild) {
  // tsdown runs with clean:false (to keep tsc declarations), and `tsc` leaves old outputs
  // behind when build config changes. Wipe dist before rebuilding so `files: ["dist"]`
  // never packs stale unbundled module files left over from older builds.
  for (const pkgName of ['dsh-plugin', 'core']) {
    rmSync(path.join(REPO_ROOT, 'packages', pkgName, 'dist'), { recursive: true, force: true })
  }
  console.log('[pack:plugin] running clean workspace build...')
  buildWorkspace()
}

mkdirSync(destDir, { recursive: true })
for (const name of readdirSync(destDir)) {
  if (name.startsWith('dreamora-dsh-plugin') && name.endsWith('.tgz')) {
    rmSync(path.join(destDir, name), { force: true })
  }
}

console.log('[pack:plugin] packing packages/dsh-plugin...')
runPnpm(['pack', '--pack-destination', destDir], PKG_DIR)

const rawName = `dreamora-dsh-plugin-${pkg.version}.tgz`
const rawPath = path.join(destDir, rawName)
assert.ok(existsSync(rawPath), `expected pack output missing: ${rawPath}`)

const fixedName = 'dreamora-dsh-plugin.tgz'
const fixedPath = path.join(destDir, fixedName)
copyFileSync(rawPath, fixedPath)

const lockHashAfter = sha256File(LOCK_PATH)
assert.equal(lockHashAfter, lockHashBefore, 'pnpm pack modified pnpm-lock.yaml — restore it and check managePackageManagerVersions=false')

console.log(JSON.stringify({
  version: pkg.version,
  fixedTarball: fixedPath,
  versionedTarball: rawPath,
  bytes: statSync(fixedPath).size,
  sha256: sha256File(fixedPath),
  lockfileUnchanged: true,
}, null, 2))
