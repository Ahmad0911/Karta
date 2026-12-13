import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { insertUser } from '../src/modules/auth/users.ts'
import { hashPassword, newId } from '../src/platform/crypto.ts'
import type { PaystackClient, PaystackVerify } from '../src/platform/paystack.ts'
import { ORIGIN, PASSWORD, signUp, start, uniqueEmail, verify, type Client, type Harness } from './harness.ts'

class FakePaystack implements PaystackClient {
  results = new Map<string, PaystackVerify>()
  async initialize(i: { reference: string }) { return { authorizationUrl: `https://x.test/${i.reference}`, reference: i.reference } }
  async verify(reference: string) { return this.results.get(reference) ?? { status: 'pending' as const, amountKobo: 0, currency: 'NGN', reference } }
  async refund() { return { status: 'completed' as const } }
}
let h: Harness, ps: FakePaystack, admin: Client
const ship = { state: 'FCT (Abuja)', city: 'Abuja', address: '12 Example Street, Wuse' }
const today = () => new Date(h.deps.clock.now()).toISOString().slice(0, 10)
before(async () => { ps = new FakePaystack(); h = await start({ PAYSTACK_SECRET_KEY: 'sk_test_abc123' }, { paystack: ps }); admin = await h.makeAdmin() })
after(async () => { await h.close() })

async function driver(name = 'Driver Dan') {
  const email = uniqueEmail('driver'); const id = newId()
  insertUser(h.deps.db, { id, email, name, phone: '08031112222', role: 'logistics', passwordHash: await hashPassword(PASSWORD, h.deps.config.scryptN), emailVerifiedAt: new Date().toISOString(), now: new Date().toISOString() })
  const c = h.client(); assert.equal((await c.post('/api/auth/login', { email, password: PASSWORD })).status, 200)
  return { c, id }
}
/** A paid order whose vendor has marked it ready: the delivery job exists, unassigned. */
async function readyJob(over: { assembly?: boolean } = {}) {
  const v = await signUp(h, { role: 'vendor', businessName: 'Ade Woodworks' })
  h.deps.db.prepare('INSERT INTO vendor_applications (id,user_id,status,business,contact,payout,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(`app_${v.user.id}`, v.user.id, 'approved', JSON.stringify({ address: '5 Workshop Road, Wuse II', city: 'Abuja', state: 'FCT (Abuja)' }), JSON.stringify({ phone: '08055550000' }), '{}', new Date().toISOString(), new Date().toISOString())
  const lid = (await v.c.post('/api/vendor/listings', { name: 'Walnut sofa' })).body.id
  await v.c.put(`/api/vendor/listings/${lid}`, { categoryId: 'sofas', room: 'living', description: 'A three-seater curved sofa with solid walnut legs and a washable linen cover.', material: 'Walnut', dimensions: '210 × 95 cm', priceKobo: 10_000_000, stock: 10, assemblyAvailable: true, images: ['https://cdn.karta.test/a.jpg'] })
  await v.c.post(`/api/vendor/listings/${lid}/submit`); await admin.post(`/api/admin/listings/${lid}/review`, { decision: 'approve' })
  const b = await signUp(h, { name: 'Chidinma Okafor' }); await verify(h, b.c, 'phone', b.u.phone as string)
  const o = (await b.c.post('/api/orders', { lines: [{ listingId: lid, qty: 1, assembly: over.assembly }], ship })).body
  const p = (await b.c.post('/api/payments/initialize', { orderId: o.id, returnUrl: `${ORIGIN}/x` })).body
  ps.results.set(p.reference, { status: 'success', amountKobo: o.totalKobo, currency: 'NGN', reference: p.reference })
  await b.c.get(`/api/payments/verify/${p.reference}`)
  const vo = (await v.c.get('/api/vendor/orders')).body.orders[0]
  for (let i = 0; i < 3; i++) await v.c.post(`/api/vendor/orders/${vo.id}/advance`)
  const job = ((await admin.get('/api/admin/deliveries?status=unassigned')).body.deliveries as { id: string; orderNumber: string }[]).find((x) => x.orderNumber === vo.number)!
  return { v, b, vo, job }
}
const assign = (jobId: string, driverId: string, extra: object = {}) => admin.post(`/api/admin/deliveries/${jobId}/assign`, { driverId, scheduledFor: today(), ...extra })
const step = (c: Client, id: string, what: string, body?: object) => c.post(`/api/logistics/deliveries/${id}/${what}`, body)
const codeFor = (b: { u: { phone?: string | null } }) => h.notifier.last(b.u.phone as string)!.code

describe('assigning a driver', () => {
  it('only staff assign, to a real active driver, for a sensible date', async () => {
    const { v, b, job } = await readyJob(); const d = await driver()
    for (const c of [v.c, b.c, d.c]) assert.equal((await c.post(`/api/admin/deliveries/${job.id}/assign`, { driverId: d.id, scheduledFor: today() })).status, 403)
    assert.equal((await assign(job.id, 'nobody')).status, 422)
    assert.equal((await assign(job.id, v.user.id)).status, 422, 'a vendor is not a driver')
    assert.equal((await assign(job.id, d.id, { scheduledFor: '2020-01-01' })).status, 422, 'not in the past')
    assert.equal((await assign(job.id, d.id, { scheduledFor: '2099-01-01' })).status, 422, 'not years ahead')
    const ok = await assign(job.id, d.id, { handlingNote: 'Fragile: glass top' })
    assert.equal(ok.status, 200); assert.equal(ok.body.status, 'assigned'); assert.equal(ok.body.driverName, 'Driver Dan'); assert.equal(ok.body.handlingNote, 'Fragile: glass top')
  })
  it('a deactivated driver cannot be given a job', async () => {
    const { job } = await readyJob(); const d = await driver()
    h.deps.db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(new Date().toISOString(), d.id)
    assert.equal((await assign(job.id, d.id)).status, 422)
  })
  it('a driver sees only their own jobs, and nobody else’s', async () => {
    const a = await readyJob(), c = await readyJob(); const d1 = await driver('Driver One'), d2 = await driver('Driver Two')
    await assign(a.job.id, d1.id); await assign(c.job.id, d2.id)
    const mine = (await d1.c.get('/api/logistics/deliveries')).body.deliveries as { id: string }[]
    assert.deepEqual(mine.map((x) => x.id), [a.job.id])
    assert.equal((await d1.c.get(`/api/logistics/deliveries/${c.job.id}`)).status, 404)
    assert.equal((await step(d1.c, c.job.id, 'advance')).status, 404)
    assert.equal((await a.b.c.get('/api/logistics/deliveries')).status, 403)
    assert.equal((await a.v.c.get('/api/logistics/deliveries')).status, 403)
  })
  it('the driver gets what they need to do the job, and never the code', async () => {
    const { b, job } = await readyJob({ assembly: true }); const d = await driver(); await assign(job.id, d.id)
    const j = (await d.c.get(`/api/logistics/deliveries/${job.id}`)).body
    assert.equal(j.pickupAddress, '5 Workshop Road, Wuse II, Abuja, FCT (Abuja)'); assert.equal(j.pickupPhone, '08055550000')
    assert.equal(j.customerPhone, b.u.phone); assert.equal(j.dropoffAddress, '12 Example Street, Wuse'); assert.equal(j.assemblyRequested, true)
    assert.deepEqual(j.items, ['Walnut sofa × 1'])
    assert.ok(!/code|hash|salt/i.test(Object.keys(j).join(',')))
  })
})

describe('the trip and the customer’s code', () => {
  it('assigned → picked up → in transit → out for delivery, one step at a time, and the vendor’s order follows', async () => {
    const { v, vo, job } = await readyJob(); const d = await driver(); await assign(job.id, d.id)
    assert.equal((await step(d.c, job.id, 'complete', { code: '123456', recipientName: 'Chidinma' })).status, 409, 'cannot complete before arriving')
    assert.equal((await step(d.c, job.id, 'advance')).body.status, 'picked_up')
    assert.equal((await v.c.get(`/api/vendor/orders/${vo.id}`)).body.status, 'with_logistics')
    assert.equal((await step(d.c, job.id, 'advance')).body.status, 'in_transit')
    assert.equal((await step(d.c, job.id, 'advance')).body.status, 'out_for_delivery')
    assert.equal((await step(d.c, job.id, 'advance')).status, 409, 'only completing or failing from here')
  })
  it('the customer gets the code by text only when the driver arrives, and the code is stored as a hash', async () => {
    const { b, job } = await readyJob(); const d = await driver(); await assign(job.id, d.id)
    const before = h.notifier.sent.length
    await step(d.c, job.id, 'advance'); await step(d.c, job.id, 'advance')
    assert.equal(h.notifier.sent.length, before, 'no text until arrival')
    await step(d.c, job.id, 'advance')
    const msg = h.notifier.last(b.u.phone as string)!
    assert.equal(msg.template, 'delivery_code'); assert.equal(msg.channel, 'sms'); assert.match(msg.code, /^\d{6}$/)
    const row = h.deps.db.prepare('SELECT code_hash FROM deliveries WHERE id = ?').get(job.id) as { code_hash: string }
    assert.ok(row.code_hash && !row.code_hash.includes(msg.code))
  })
  it('the right code completes it: proof is saved, the vendor’s order is delivered, and the code is single-use', async () => {
    const { v, b, vo, job } = await readyJob(); const d = await driver(); await assign(job.id, d.id)
    for (let i = 0; i < 3; i++) await step(d.c, job.id, 'advance')
    assert.equal((await step(d.c, job.id, 'complete', { code: '000000', recipientName: 'Chidinma' })).status, 422, 'wrong code')
    assert.equal((await step(d.c, job.id, 'complete', { code: codeFor(b), recipientName: 'C' })).status, 422, 'recipient name needed')
    const done = await step(d.c, job.id, 'complete', { code: codeFor(b), recipientName: 'Chidinma Okafor', note: 'Left with security at the gate' })
    assert.equal(done.status, 200); assert.equal(done.body.status, 'delivered'); assert.equal(done.body.proof.recipientName, 'Chidinma Okafor')
    assert.equal((await v.c.get(`/api/vendor/orders/${vo.id}`)).body.status, 'delivered')
    assert.equal((await step(d.c, job.id, 'complete', { code: codeFor(b), recipientName: 'Chidinma Okafor' })).status, 409, 'cannot be delivered twice')
    assert.ok(done.body.events.map((e: { status: string }) => e.status).includes('delivered'))
  })
  it('five wrong codes lock it, and staff can resend a fresh one', async () => {
    const { b, job } = await readyJob(); const d = await driver(); await assign(job.id, d.id)
    for (let i = 0; i < 3; i++) await step(d.c, job.id, 'advance')
    const real = codeFor(b)
    const guess = real === '111111' ? '222222' : '111111'
    for (let i = 0; i < 5; i++) assert.equal((await step(d.c, job.id, 'complete', { code: guess, recipientName: 'Someone' })).status, 422)
    assert.equal((await step(d.c, job.id, 'complete', { code: real, recipientName: 'Someone' })).status, 409, 'even the right code is refused now')
    assert.equal((await d.c.post(`/api/admin/deliveries/${job.id}/resend-code`)).status, 403)
    assert.equal((await admin.post(`/api/admin/deliveries/${job.id}/resend-code`)).status, 200)
    assert.equal((await step(d.c, job.id, 'complete', { code: codeFor(b), recipientName: 'Chidinma Okafor' })).status, 200)
  })
  it('the proof photo must be one of ours', async () => {
    const { b, job } = await readyJob(); const d = await driver(); await assign(job.id, d.id)
    for (let i = 0; i < 3; i++) await step(d.c, job.id, 'advance')
    assert.equal((await step(d.c, job.id, 'complete', { code: codeFor(b), recipientName: 'Chidinma', photo: 'data:image/png;base64,AAAA' })).status, 422)
    assert.equal((await step(d.c, job.id, 'complete', { code: codeFor(b), recipientName: 'Chidinma', photo: 'https://cdn.karta.test/proof.jpg' })).status, 200)
  })
})

describe('when a delivery fails', () => {
  it('needs a reason, can be retried with a new code, and is flagged after a second failure', async () => {
    const { b, job } = await readyJob(); const d = await driver(); await assign(job.id, d.id)
    assert.equal((await step(d.c, job.id, 'fail', { reason: 'wrong_address' })).status, 409, 'not on the road yet')
    for (let i = 0; i < 3; i++) await step(d.c, job.id, 'advance')
    assert.equal((await step(d.c, job.id, 'fail', { reason: 'other', note: 'no' })).status, 422, '"other" needs a description')
    const first = await step(d.c, job.id, 'fail', { reason: 'customer_unreachable', note: 'Phone off' })
    assert.equal(first.body.status, 'failed'); assert.equal(first.body.attempts, 1); assert.equal(first.body.failureReason, 'customer_unreachable')
    const oldCode = codeFor(b)
    assert.equal((await step(d.c, job.id, 'advance')).body.status, 'out_for_delivery', 'retry')
    assert.notEqual(codeFor(b), oldCode, 'a fresh code is sent for the new attempt')
    await step(d.c, job.id, 'fail', { reason: 'customer_refused' })
    assert.ok(h.deps.db.prepare("SELECT 1 FROM audit_log WHERE action = 'delivery.repeated_failure' AND entity_id = ?").get(job.id))
  })
  it('staff can reassign a failed delivery to another driver, but not one already on the road', async () => {
    const { job } = await readyJob(); const d1 = await driver('First'), d2 = await driver('Second'); await assign(job.id, d1.id)
    for (let i = 0; i < 3; i++) await step(d1.c, job.id, 'advance')
    assert.equal((await assign(job.id, d2.id)).status, 409)
    await step(d1.c, job.id, 'fail', { reason: 'wrong_address' })
    const re = await assign(job.id, d2.id)
    assert.equal(re.status, 200); assert.equal(re.body.driverName, 'Second')
    assert.equal((await d1.c.get(`/api/logistics/deliveries/${job.id}`)).status, 404, 'the first driver loses it')
  })
  it('a text that fails to send does not block the driver; staff are told', async () => {
    const { b, job } = await readyJob(); const d = await driver(); await assign(job.id, d.id)
    await step(d.c, job.id, 'advance'); await step(d.c, job.id, 'advance')
    const real = h.notifier.send.bind(h.notifier)
    h.notifier.send = async () => { throw new Error('sms down') }
    const arrive = await step(d.c, job.id, 'advance')
    h.notifier.send = real
    assert.equal(arrive.status, 200); assert.equal(arrive.body.status, 'out_for_delivery')
    assert.ok(h.deps.db.prepare("SELECT 1 FROM audit_log WHERE action = 'delivery.code_not_sent' AND entity_id = ?").get(job.id))
    assert.equal((await admin.post(`/api/admin/deliveries/${job.id}/resend-code`)).status, 200)
    assert.equal((await step(d.c, job.id, 'complete', { code: codeFor(b), recipientName: 'Chidinma Okafor' })).status, 200)
  })
})
