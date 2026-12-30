import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import test from 'node:test'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const patchText = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const screenshots = JSON.parse(readFileSync(new URL('../screenshots.json', import.meta.url), 'utf8'))
const workspaceYaml = readFileSync(new URL('../../../pnpm-workspace.yaml', import.meta.url), 'utf8')

const FIXED_TARBALL_URL = 'https://github.com/ICU-bit/dreamora/releases/latest/download/dreamora-dsh-plugin.tgz'

test('public release manifest uses a clean stable semver and release metadata', () => {
  assert.equal(pkg.name, '@dreamora/dsh-plugin')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/u, 'package version must be plain X.Y.Z for dshmarket release updates')
  assert.notEqual(pkg.private, true)
  assert.ok(typeof pkg.description === 'string' && pkg.description.length >= 40)
  assert.equal(pkg.license, 'Apache-2.0')
  assert.equal(pkg.repository?.url, 'git+https://github.com/ICU-bit/dreamora.git')
  assert.equal(pkg.repository?.directory, 'packages/dsh-plugin')
  assert.equal(pkg.type, 'module')
})

test('runtime dependencies stay empty and host compatibility declarations are accurate', () => {
  assert.deepEqual(pkg.dependencies ?? {}, {})
  assert.equal(pkg.engines.dsh, '>=0.4.0-rc.1 <0.5.0')
  assert.equal(pkg.engines.node, '^24.22.3 || >=26.13.1')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(pkg.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-sidebar'))
  assert.deepEqual(pkg.files, ['dist', 'cordis.patch.yml'])
})

test('all host peer dependencies are optional and cover 0.4.x without pinning one rc', () => {
  const peerMeta = pkg.peerDependenciesMeta ?? {}
  const peerKeys = Object.keys(pkg.peerDependencies)
  assert.equal(peerKeys.length, 8)
  for (const key of peerKeys) {
    assert.equal(peerMeta[key]?.optional, true, `${key} must be optional`)
    if (key.startsWith('@deepseek-ai/dsh-')) {
      assert.equal(pkg.peerDependencies[key], '>=0.4.0-rc.1 <0.5.0', `${key} should span 0.4.x`)
    }
  }
})

test('cordis bundle patch inserts dreamora cleanly without local-only notes', () => {
  assert.match(patchText, /- insert:\s*\n\s*- id: dreamora\s*\n\s*name: '@dreamora\/dsh-plugin'/u)
  assert.doesNotMatch(patchText, /local checkout|not applied automatically/iu)
})

test('package READMEs exist and point to the fixed latest/download asset URL', () => {
  for (const file of ['README.md', 'README.zh-CN.md']) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${file} missing`)
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    assert.ok(text.includes(FIXED_TARBALL_URL), `${file} must include the fixed release tarball URL`)
  }
})

test('screenshots.json lists 1-8 existing local images inside the package directory', () => {
  assert.ok(Array.isArray(screenshots) && screenshots.length >= 1 && screenshots.length <= 8)
  for (const rel of screenshots) {
    assert.equal(typeof rel, 'string')
    assert.equal(isAbsolute(rel), false)
    assert.ok(!normalize(rel).startsWith('..'), `screenshot path must not escape package dir: ${rel}`)
    assert.ok(existsSync(new URL(`../${rel}`, import.meta.url)), `screenshot missing: ${rel}`)
  }
})

test('workspace disables pnpm self-management so pack never injects @pnpm/exe into lockfile', () => {
  assert.match(workspaceYaml, /^managePackageManagerVersions:\s*false$/mu)
  assert.match(workspaceYaml, /^packageManagerStrict:\s*false$/mu)
})
