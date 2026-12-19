// Downloads the published @markee_team/sdk versions that the fork compatibility matrix in
// frontend/tests/sdk-create-stream-fork.test.ts runs against the current API (AGENTS.md, "Required
// compatibility verification"):
//   - 0.1.0-alpha.22, the compatibility baseline
//   - 0.1.0-beta.17, to exercise its API-provided two-step rental instructions
//   - the version each controlled integration in examples/ pins
//   - npm's latest
//
//   node .github/scripts/fetch-published-sdks.mjs <dir>
//
// Each version is extracted to <dir>/<version>/package. Prints MARKEE_PUBLISHED_SDK_DIR and
// MARKEE_PUBLISHED_SDK_VERSIONS, and appends them to $GITHUB_ENV in CI.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const BASELINE = '0.1.0-alpha.22'
const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/
const root = resolve(import.meta.dirname, '../..')
const dir = resolve(process.argv[2] || 'published-sdk')

const pinned = []
for (const example of readdirSync(join(root, 'examples'))) {
  const manifest = join(root, 'examples', example, 'package.json')
  if (!existsSync(manifest)) continue
  const spec = JSON.parse(readFileSync(manifest, 'utf8')).dependencies?.['@markee_team/sdk']
  // "latest" and ranges resolve to latest, which is already included.
  if (spec && EXACT.test(spec)) pinned.push(spec)
}
const latest = execFileSync('npm', ['view', '@markee_team/sdk@latest', 'version'], { encoding: 'utf8' }).trim()
const versions = [...new Set([BASELINE, '0.1.0-beta.17', ...pinned, latest])]
for (const version of versions) {
  if (!EXACT.test(version)) throw new Error(`Not an exact version: ${version}`)
  const target = join(dir, version)
  mkdirSync(target, { recursive: true })
  const tarball = execFileSync('npm', ['pack', `@markee_team/sdk@${version}`, '--silent'], { cwd: target, encoding: 'utf8' }).trim().split('\n').pop()
  execFileSync('tar', ['-xzf', tarball], { cwd: target })
  if (!existsSync(join(target, 'package', 'dist', 'index.js'))) throw new Error(`${version} has no dist/index.js`)
}
const lines = [`MARKEE_PUBLISHED_SDK_DIR=${dir}`, `MARKEE_PUBLISHED_SDK_VERSIONS=${versions.join(',')}`]
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `${lines.join('\n')}\n`)
console.log(lines.join('\n'))
