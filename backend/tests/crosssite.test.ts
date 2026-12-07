import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { start, type Harness } from './harness.ts'

describe('cookie SameSite follows the config', () => {
  let a: Harness, b: Harness
  before(async () => { a = await start(); b = await start() })
  after(async () => { await a.close(); await b.close() })
  it('Lax by default; None only when the config asks (staging)', async () => {
    const cookie = async (h: Harness) => {
      const r = await fetch(`${h.url}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-karta-client': 'web' }, body: JSON.stringify({ name: 'Ade Okafor', email: `a${Math.random()}@mail.com`, phone: '08031234567', password: 'Cedar-Lantern-Quartz-81', role: 'customer' }) })
      return r.headers.getSetCookie().join(' | ')
    }
    assert.match(await cookie(a), /SameSite=Lax/)
    ;(b.deps.config as { cookieSameSite: string }).cookieSameSite = 'None'
    assert.match(await cookie(b), /SameSite=None/)
  })
})
