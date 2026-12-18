// Runs every logic test in the right mode. Usage: npm run test:logic
import { spawnSync } from 'node:child_process'

const suites = [
  ['test.mjs', false], ['test2.mjs', false], ['test3.mjs', false], ['test4.mjs', false], ['test5.mjs', false],
  ['test6.mjs', false], ['test7.mjs', true], ['test8.mjs', false], ['test9.mjs', true], ['test10.mjs', false], ['test11.mjs', true], ['test12.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test13.mjs', true], ['test14.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test15.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test16.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test17.mjs', false], ['test18.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test19.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test20.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test21.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test22.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test23.mjs', false, { KARTA_API: 'http://api.test/api' }], ['test24.mjs', false, { KARTA_API: 'http://api.test/api' }],
]
let failed = 0
for (const [file, dev, extra] of suites) {
  const r = spawnSync(process.execPath, ['--no-warnings', '--import', './dev-tests/register.mjs', `dev-tests/${file}`], {
    env: { ...process.env, KARTA_DEV: dev ? '1' : '0', ...(extra ?? {}) }, encoding: 'utf8',
  })
  const line = (r.stdout.match(/\d+ passed, \d+ failed/) ?? [r.status === 0 ? 'ok' : 'FAILED'])[0]
  console.log(`${r.status === 0 ? '✓' : '✗'} ${file.padEnd(12)} ${dev ? '(dev) ' : '      '}${line}`)
  if (r.status !== 0) { failed++; console.log(r.stdout.split('\n').filter((l) => l.includes('FAIL')).join('\n') || r.stderr) }
}
process.exit(failed ? 1 : 0)
