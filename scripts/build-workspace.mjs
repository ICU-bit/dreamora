#!/usr/bin/env node
/**
 * Build Core and the DSH plugin without invoking a nested global `pnpm` binary.
 *
 * Some Windows environments have a broken global/Corepack pnpm shim (for example pnpm 12's
 * package-manager-store symlink). Root package.json scripts call this file directly, and
 * pnpm itself is invoked as `node <pnpm.cjs>` per package so no inner `pnpm` shim is spawned.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function resolvePnpmInvocation() {
  const localPnpm10 = path.join(os.tmpdir(), 'dreamora-pnpm10-js', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')
  const fromEnv = process.env.DREAMORA_PNPM_CJS || process.env.SMOKE_PNPM_CJS
  if (fromEnv && existsSync(fromEnv)) return { command: process.execPath, prefix: [fromEnv] }
  if (existsSync(localPnpm10)) return { command: process.execPath, prefix: [localPnpm10] }
  if (process.env.npm_execpath && /\.(?:cjs|js|mjs)$/u.test(process.env.npm_execpath)) {
    return { command: process.execPath, prefix: [process.env.npm_execpath] }
  }
  return { command: 'pnpm', prefix: [], shell: true }
}

export function runPnpm(args, cwd = REPO_ROOT) {
  const pnpm = resolvePnpmInvocation()
  const fullArgs = [
    ...pnpm.prefix,
    '--config.manage-package-manager-versions=false',
    '--config.package-manager-strict=false',
    ...args,
  ]
  const r = spawnSync(pnpm.command, fullArgs, {
    cwd,
    encoding: 'utf8',
    shell: pnpm.shell ?? false,
    env: { ...process.env, COREPACK_ENABLE_PROJECT_SPEC: '0', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
  })
  if (r.status !== 0) {
    throw new Error(`pnpm ${args.join(' ')} failed (${r.status}):\n${r.stdout ?? ''}\n${r.stderr ?? ''}`)
  }
  if (r.stdout && r.stdout.trim()) process.stdout.write(r.stdout)
  return r.stdout ?? ''
}

export function buildWorkspace() {
  const packages = ['packages/core', 'packages/dsh-plugin']
  for (const rel of packages) {
    const dir = path.join(REPO_ROOT, ...rel.split('/'))
    assert.ok(existsSync(path.join(dir, 'package.json')), `missing package.json in ${rel}`)
    console.log(`[build] ${rel}`)
    runPnpm(['run', 'build'], dir)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildWorkspace()
}
