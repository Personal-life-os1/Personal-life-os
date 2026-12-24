// Helpers for the release workflow.
//   node scripts/release.mjs config <owner/repo> <out.json>      build settings that switch updates on
//   node scripts/release.mjs manifest <owner/repo> <folder>      collect files and write latest.json
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [, , cmd, repo, target] = process.argv
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const app = JSON.parse(readFileSync('src-tauri/app/tauri.conf.json', 'utf8')).version
if (version !== app) throw new Error(`package.json is ${version} but tauri.conf.json is ${app}`)
if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) throw new Error('repository name missing')

if (cmd === 'config') {
  writeFileSync(target, JSON.stringify({ bundle: { createUpdaterArtifacts: true }, plugins: { updater: { endpoints: [`https://github.com/${repo}/releases/latest/download/latest.json`] } } }))
} else if (cmd === 'manifest') {
  const files = readdirSync(target, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
  const one = (end) => { const m = files.filter((f) => f.endsWith(end)); if (m.length !== 1) throw new Error(`expected one ${end}, found ${m.length}`); return m[0] }
  mkdirSync('release', { recursive: true })
  const put = (from, name) => { copyFileSync(from, join('release', name)); return `https://github.com/${repo}/releases/download/v${version}/${name}` }
  const sig = (end) => readFileSync(one(end + '.sig'), 'utf8').trim()
  put(one('.dmg'), `PersonalLifeOS-${version}-mac.dmg`)
  const mac = { signature: sig('.app.tar.gz'), url: put(one('.app.tar.gz'), `PersonalLifeOS-${version}-mac.app.tar.gz`) }
  const win = { signature: sig('-setup.exe'), url: put(one('-setup.exe'), `PersonalLifeOS-${version}-windows-setup.exe`) }
  writeFileSync('release/latest.json', JSON.stringify({ version, notes: '', pub_date: new Date().toISOString(), platforms: { 'darwin-aarch64': mac, 'darwin-x86_64': mac, 'windows-x86_64': win } }, null, 2))
} else throw new Error('unknown command')
