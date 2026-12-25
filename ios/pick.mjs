// Reads what Xcode and its device tool report, and prints the one thing the installer needs.
import { readFileSync } from 'node:fs'
const s = readFileSync(0, 'utf8')
if (process.argv[2] === 'team') {
  // Teams of the accounts signed in to Xcode, as an XML property list. A paid membership comes first.
  const teams = [...s.matchAll(/<dict>((?:(?!<dict>)[\s\S])*?)<\/dict>/g)].map(([, d]) => ({
    id: d.match(/<key>teamID<\/key>\s*<string>([A-Z0-9]{10})<\/string>/)?.[1],
    free: /<key>isFreeProvisioningTeam<\/key>\s*<(true|integer>1)/.test(d),
  })).filter((x) => x.id)
  teams.sort((a, b) => a.free - b.free)
  if (teams[0]) console.log(teams[0].id)
} else {
  const all = JSON.parse(s).result?.devices ?? []
  const ok = all.filter((d) => d.hardwareProperties?.platform === 'iOS' && d.connectionProperties?.pairingState === 'paired')
  const wired = (d) => (d.connectionProperties.transportType === 'wired' ? 0 : 1)
  ok.sort((a, b) => wired(a) - wired(b))
  if (ok[0]) console.log(ok[0].hardwareProperties.udid, ok[0].deviceProperties?.developerModeStatus || 'unknown', ok[0].deviceProperties?.name || 'iPhone')
}
