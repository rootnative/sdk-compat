#!/usr/bin/env node
/**
 * Install a runtime candidate into a fixture, in place of the version that the
 * fixture pins.
 *
 * `web` gates `@rootnative/web-metro` this way. The CLI fixture pins
 * web-metro as its web runtime, so the cell can run each library on the
 * candidate. `yarn add` of the tarballs isn't enough: the web-metro tarball
 * depends on the exact version of `@rootnative/web`, and before the release
 * bump that version is on npm. Yarn then puts the npm copy under web-metro,
 * and the bundle loads it in place of the candidate. A `resolutions` entry for
 * each package of the artifact sends every dependency on it to the tarball.
 * Yarn doesn't apply `resolutions` to a package that the fixture lists itself,
 * so that dependency gets the tarball as its own spec.
 *
 * Usage: node scripts/install-runtime.mjs <fixture> <tarball>...
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const [fixture, ...tarballs] = process.argv.slice(2)
if (!fixture || tarballs.length === 0) {
  console.error('usage: install-runtime.mjs <fixture> <tarball>...')
  process.exit(2)
}

const dir = join('fixtures', fixture)
const manifestFile = join(dir, 'package.json')
const lockFile = join(dir, 'yarn.lock')

// The name of each entry in a yarn classic lockfile, and whether each entry of
// that name resolves to a local file.
const lockEntries = () => {
  const entries = new Map()
  let names = []
  for (const line of readFileSync(lockFile, 'utf8').split('\n')) {
    if (/^[^\s#].*:$/.test(line)) {
      names = line
        .slice(0, -1)
        .split(', ')
        .map((pattern) => pattern.replace(/^"|"$/g, ''))
        .map((pattern) => pattern.slice(0, pattern.indexOf('@', 1)))
    } else if (line.startsWith('  resolved ')) {
      const local = line.startsWith('  resolved "file:')
      for (const name of names) {
        entries.set(name, (entries.get(name) ?? true) && local)
      }
    }
  }
  return entries
}

const candidates = tarballs.map((tarball) => {
  const manifest = execFileSync(
    'tar',
    ['-xzOf', tarball, 'package/package.json'],
    { encoding: 'utf8' },
  )
  // Relative to the fixture: yarn writes a dependency's `file:` path that way,
  // and the same spec in both fields gives one lockfile entry.
  return {
    name: JSON.parse(manifest).name,
    file: relative(dir, resolve(tarball)),
  }
})

// A runtime candidate replaces a package of the runtime. A package that the
// fixture doesn't have means the wrong fixture or the wrong artifact, and the
// cell would then test something that no app installs.
const before = lockEntries()
const foreign = candidates.filter(({ name }) => !before.has(name))
if (foreign.length) {
  console.error(
    `[install-runtime] ${fixture} has no ${foreign.map((c) => c.name).join(', ')} in its runtime. ` +
      'A runtime candidate replaces a package that the fixture pins.',
  )
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
manifest.resolutions = {
  ...manifest.resolutions,
  ...Object.fromEntries(
    candidates.map(({ name, file }) => [name, `file:${file}`]),
  ),
}
for (const field of ['dependencies', 'devDependencies']) {
  for (const { name, file } of candidates) {
    if (manifest[field]?.[name] !== undefined) {
      manifest[field][name] = `file:${file}`
    }
  }
}
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n')

execFileSync('yarn', ['install'], {
  cwd: dir,
  stdio: ['ignore', 'ignore', 'inherit'],
})

const after = lockEntries()
const missed = candidates.filter(({ name }) => !after.get(name))
if (missed.length) {
  console.error(
    `[install-runtime] the lockfile still takes ${missed.map((c) => c.name).join(', ')} from the registry.`,
  )
  process.exit(1)
}

for (const { name, file } of candidates) {
  const { version } = JSON.parse(
    readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8'),
  )
  console.log(`[install-runtime] ${name} ${version} from ${file}`)
}
