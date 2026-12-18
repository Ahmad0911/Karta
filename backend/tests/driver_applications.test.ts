import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { signUp, start, verify, type Client, type Harness } from './harness.ts'

let h: Harness, admin: Client
before(async () => { h = await start(); admin = await h.makeAdmin() })
after(async () => { await h.close() })

const docs = [{ kind: 'government_id', fileName: 'nin.jpg', sizeKb: 220 }, { kind: 'drivers_licence', fileName: 'licence.pdf', sizeKb: 300 }, { kind: 'vehicle_papers', fileName: 'papers.png', sizeKb: 180 }]
const good = (over: object = {}) => ({ name: 'Musa Danladi', phone: '08031112222', state: 'FCT (Abuja)', city: 'Abuja', vehicle: 'van', plateNumber: 'ABC-123DE', licenceNumber: 'LAG12345678', experienceYears: 6, guarantorName: 'Hajiya Zainab', guarantorPhone: '08055556666', documents: docs, agreed: true, ...over })
async function applicant(verified = true) { const a = await signUp(h); if (verified) await verify(h, a.c, 'phone', a.u.phone as string); return a }

describe('applying to drive', () => {
  it('needs a signed-in customer; the phone can be verified later, but approval waits for it', async () => {
    assert.equal((await h.client().post('/api/driver-applications', good())).status, 401)
    const raw = await applicant(false)
    const id = (await raw.c.post('/api/driver-applications', good())).body.id
    assert.ok(id, 'a new sign-up can apply straight away')
    assert.equal((await admin.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'approve' })).status, 422, 'but cannot be approved until the phone is verified')
    await verify(h, raw.c, 'phone', raw.u.phone as string)
    assert.equal((await admin.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'approve' })).status, 200)
    const v = await signUp(h, { role: 'vendor', businessName: 'Some Shop' })
    assert.equal((await v.c.post('/api/driver-applications', good())).status, 403, 'vendors stay separate from drivers')
    assert.equal((await admin.post('/api/driver-applications', good())).status, 403)
  })
  it('validates everything on the server', async () => {
    const a = await applicant()
    for (const bad of [{ name: 'M' }, { phone: '123' }, { vehicle: 'helicopter' }, { plateNumber: '!!' }, { licenceNumber: 'abc' }, { experienceYears: 90 }, { experienceYears: -1 },
      { guarantorPhone: '08031112222' }, { documents: docs.slice(0, 2) }, { documents: [{ ...docs[0], fileName: 'virus.exe' }, docs[1], docs[2]] }, { agreed: false }]) {
      assert.equal((await a.c.post('/api/driver-applications', good(bad))).status, 422, JSON.stringify(bad))
    }
  })
  it('a good application is under review; applying twice is refused; the applicant can read it back', async () => {
    const a = await applicant()
    const r = await a.c.post('/api/driver-applications', good())
    assert.equal(r.status, 201); assert.equal(r.body.status, 'under_review'); assert.equal(r.body.plateNumber, 'ABC-123DE')
    assert.equal((await a.c.post('/api/driver-applications', good())).status, 409)
    assert.equal((await a.c.get('/api/driver-applications/mine')).body.application.status, 'under_review')
    const other = await applicant(); assert.equal((await other.c.get('/api/driver-applications/mine')).body.application, null)
  })
})

describe('staff decide', () => {
  it('only staff see applications or decide them', async () => {
    const a = await applicant(); const id = (await a.c.post('/api/driver-applications', good())).body.id
    assert.equal((await a.c.get('/api/admin/driver-applications')).status, 403)
    assert.equal((await a.c.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'approve' })).status, 403, 'nobody approves themselves')
    const list = (await admin.get('/api/admin/driver-applications')).body.applications as { id: string; email: string; phoneVerified: boolean }[]
    assert.ok(list.some((x) => x.id === id && x.email === a.u.email && x.phoneVerified === true))
  })
  it('approving upgrades the account to a driver straight away, and records who and when', async () => {
    const a = await applicant(); const id = (await a.c.post('/api/driver-applications', good())).body.id
    assert.equal((await a.c.get('/api/logistics/deliveries')).status, 403, 'a customer cannot see jobs')
    const ok = await admin.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'approve' })
    assert.equal(ok.status, 200); assert.equal(ok.body.status, 'approved'); assert.deepEqual(ok.body.log.map((l: { action: string }) => l.action), ['submitted', 'approved'])
    assert.equal((await a.c.get('/api/auth/me')).body.user.role, 'logistics')
    assert.equal((await a.c.get('/api/logistics/deliveries')).status, 200, 'the same session now sees driver jobs')
    assert.equal((await a.c.post('/api/driver-applications', good())).status, 403, 'and is no longer a customer')
    assert.equal((await admin.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'approve' })).status, 409, 'decided once')
  })
  it('cannot approve someone whose phone is no longer verified, or who is not a customer any more', async () => {
    const a = await applicant(); const id = (await a.c.post('/api/driver-applications', good())).body.id
    h.deps.db.prepare('UPDATE users SET phone_verified_at = NULL WHERE id = ?').run(a.user.id)
    assert.equal((await admin.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'approve' })).status, 422)
    const b = await applicant(); const id2 = (await b.c.post('/api/driver-applications', good())).body.id
    h.deps.db.prepare("UPDATE users SET role = 'vendor' WHERE id = ?").run(b.user.id)
    assert.equal((await admin.post(`/api/admin/driver-applications/${id2}/decision`, { decision: 'approve' })).status, 409)
  })
  it('a rejection needs a reason the applicant can read, and they may apply again', async () => {
    const a = await applicant(); const id = (await a.c.post('/api/driver-applications', good())).body.id
    assert.equal((await admin.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'reject', note: 'no' })).status, 422)
    assert.equal((await admin.post(`/api/admin/driver-applications/${id}/decision`, { decision: 'reject', note: 'Your licence photo is unreadable.' })).body.status, 'rejected')
    const mine = (await a.c.get('/api/driver-applications/mine')).body.application
    assert.equal(mine.status, 'rejected'); assert.equal(mine.note, 'Your licence photo is unreadable.')
    assert.equal((await a.c.get('/api/auth/me')).body.user.role, 'customer')
    const again = await a.c.post('/api/driver-applications', good({ licenceNumber: 'LAG87654321' }))
    assert.equal(again.status, 201); assert.equal(again.body.status, 'under_review'); assert.equal(again.body.note, undefined)
    assert.equal((await admin.get('/api/admin/driver-applications')).body.applications.find((x: { id: string }) => x.id === id).log.length, 3)
  })
})
