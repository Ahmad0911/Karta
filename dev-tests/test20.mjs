// Run with KARTA_API=http://api.test/api and KARTA_DEV=0
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

const calls = []
const json = (s, b) => new Response(b === undefined ? null : JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
let next = null
globalThis.fetch = async (url, init = {}) => { calls.push({ path: String(url).replace('http://api.test/api', ''), body: init.body ? JSON.parse(init.body) : undefined }); if (!next) throw new Error('unexpected ' + url); const r = next; next = null; return r }

const { requestPasswordReset, resetPasswordWithCode, AUTH_API } = await import('@/store/auth.api')

console.log('\nAsking for a code')
ok('production builds use the server for resets', AUTH_API === true)
next = json(202, { ok: true })
const r1 = await requestPasswordReset('  ADE@Mail.com ')
ok('the email is tidied and sent to the server', r1.ok && calls[0].path === '/auth/password/forgot' && calls[0].body.email === 'ade@mail.com')
next = json(202, { ok: true })
ok('the answer is identical for an email with no account', (await requestPasswordReset('nobody@mail.com')).ok === true)
next = json(202, { ok: true, devCode: '123456' })
ok('a development code is passed through when the server shows one', (await requestPasswordReset('ade@mail.com')).devCode === '123456')
next = json(429, { error: { code: 'rate_limited', message: 'Too many requests. Please try again shortly.' } })
const limited = await requestPasswordReset('ade@mail.com')
ok('rate limits are explained in plain words', !limited.ok && /Too many/.test(limited.error))

console.log('\nSetting the new password')
next = json(200, { ok: true })
const done = await resetPasswordWithCode('ade@mail.com', '123456', 'Cedar-Lantern-Quartz-81')
ok('the code and password go in ONE call', done.ok && calls.at(-1).path === '/auth/password/reset' && calls.at(-1).body.code === '123456' && calls.at(-1).body.newPassword === 'Cedar-Lantern-Quartz-81')
next = json(400, { error: { code: 'invalid_code', message: 'That code isn’t right, or it has expired. Request a new one.' } })
const bad = await resetPasswordWithCode('ade@mail.com', '000000', 'Cedar-Lantern-Quartz-81')
ok('a wrong or expired code is explained, with what to do next', !bad.ok && /Request a new one/.test(bad.error))
next = json(422, { error: { code: 'validation_failed', message: 'Please check the highlighted fields.', details: { fields: { newPassword: 'That password is too common. Please choose another.' } } } })
const weak = await resetPasswordWithCode('ade@mail.com', '123456', 'password123')
ok('a weak password is explained (and the server keeps the code unspent)', !weak.ok && /too common/.test(weak.error))
const saved = [...mem.values()].join('')
ok('nothing about the reset is kept in the browser', !saved.includes('123456') && !saved.includes('Cedar-Lantern'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
