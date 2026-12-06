#!/usr/bin/env node
/**
 * Write one cell's result as JSON, in the shape of a `verified` entry in
 * support.json.
 *
 * Rule 4 says only a green run updates support.json, and a human writes the
 * row. Without a record the row is written from memory after the run, which is
 * how the file fell two releases behind. The `cell` job runs this with
 * `if: always()` and uploads the file, so a green run leaves evidence that is
 * copied, not recalled. A red run leaves the same file with `fail` in it.
 *
 * Usage:
 *   node scripts/record-result.mjs --fixture sdk-57 --spec @rootnative/inertia@0.0.12 \
 *     --peers success --no-expo success --bundle success --bundle-ios success \
 *     --bundle-web failure [--tarball <artifact>] [--runtime <artifact>] [--out results]
 *
 * The five outcome flags take a GitHub `steps.<id>.outcome` value: success,
 * failure, cancelled or skipped. A check that can't apply to the fixture gets
 * n/a, whatever its flag says: `no-expo` on an Expo app, and `bundle:ios` or
 * `bundle:web` on a fixture with no script of that name.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const arg = (flag) => {
  const i = process.argv.indexOf(flag)
  return i === -1 ? undefined : process.argv[i + 1]
}

const fixture = arg('--fixture')
const spec = arg('--spec')
if (!fixture || !spec) {
  console.error(
    'usage: record-result.mjs --fixture <name> --spec <pkg@version> ...',
  )
  process.exit(2)
}
const tarball = arg('--tarball') || ''
const runtimeArtifact = arg('--runtime') || ''
const out = arg('--out') || 'results'

const outcome = (value) =>
  ({ success: 'pass', failure: 'fail' })[value] ?? 'not run'

const installedVersion = (dir, name) => {
  const file = join(dir, 'node_modules', name, 'package.json')
  return existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8')).version
    : 'not installed'
}

// Strip the version, keeping the scope: @scope/name@1.2.3 -> @scope/name.
const at = spec.lastIndexOf('@')
const pkg = at > 0 ? spec.slice(0, at) : spec
const dir = join('fixtures', fixture)

const readJson = (file) =>
  existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
// The same rules as check-no-expo.mjs and run-cell.sh.
const isExpoApp = Boolean(readJson(join(dir, 'app.json')).expo)
const scripts = readJson(join(dir, 'package.json')).scripts ?? {}
const hasIosTarget = Boolean(scripts['bundle:ios'])
const hasWebTarget = Boolean(scripts['bundle:web'])

const result = {
  recordedOn: new Date().toISOString().slice(0, 10),
  fixture,
  spec,
  candidate: {
    name: pkg,
    version: installedVersion(dir, pkg),
    from: tarball ? `artifact ${tarball}` : 'registry',
  },
  runtime: Object.fromEntries(
    [
      'expo',
      'react',
      'react-native',
      'react-native-reanimated',
      'react-native-worklets',
      '@react-native-community/cli',
      '@rootnative/web-metro',
    ].map((name) => [name, installedVersion(dir, name)]),
  ),
  runtimeFrom: runtimeArtifact
    ? `artifact ${runtimeArtifact}`
    : 'fixture lockfile',
  cells: {
    peers: outcome(arg('--peers')),
    'no-expo': isExpoApp ? 'n/a' : outcome(arg('--no-expo')),
    bundle: outcome(arg('--bundle')),
    'bundle:ios': hasIosTarget ? outcome(arg('--bundle-ios')) : 'n/a',
    'bundle:web': hasWebTarget ? outcome(arg('--bundle-web')) : 'n/a',
  },
  // In a reusable workflow GITHUB_REPOSITORY is the caller, which is where the
  // run lives, so the link is right for inertia and ui as well as for a
  // scheduled run here.
  run: process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : 'local',
}

mkdirSync(out, { recursive: true })
const file = join(
  out,
  `${fixture}--${pkg.replace(/[@/]/g, '_')}--${result.candidate.version}.json`,
)
writeFileSync(file, JSON.stringify(result, null, 2) + '\n')
console.log(`[record-result] ${file}`)
console.log(JSON.stringify(result, null, 2))
