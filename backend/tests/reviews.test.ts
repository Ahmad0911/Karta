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
let h: Harness, ps: FakePaystack, admin: Client, driver: Client, driverId: string
const ship = { state: 'FCT (Abuja)', city: 'Abuja', address: '12 Example Street, Wuse' }

before(async () => {
  ps = new FakePaystack(); h = await start({ PAYSTACK_SECRET_KEY: 'sk_test_abc123' }, { paystack: ps }); admin = await h.makeAdmin()
  const email = uniqueEmail('driver'); driverId = newId()
  insertUser(h.deps.db, { id: driverId, email, name: 'Driver Dan', role: 'logistics', passwordHash: await hashPassword(PASSWORD, h.deps.config.scryptN), emailVerifiedAt: new Date().toISOString(), now: new Date().toISOString() })
  driver = h.client(); await driver.post('/api/auth/login', { email, password: PASSWORD })
})
after(async () => { await h.close() })

async function vendor(name: string) {
  const v = await signUp(h, { role: 'vendor', businessName: name })
  h.deps.db.prepare('INSERT INTO vendor_applications (id,user_id,status,business,contact,payout,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(`app_${v.user.id}`, v.user.id, 'approved', '{}', '{}', '{}', new Date().toISOString(), new Date().toISOString())
  const lid = (await v.c.post('/api/vendor/listings', { name: 'Walnut sofa' })).body.id
  await v.c.put(`/api/vendor/listings/${lid}`, { categoryId: 'sofas', room: 'living', description: 'A three-seater curved sofa with solid walnut legs and a washable linen cover.', material: 'Walnut', dimensions: '210 × 95 cm', priceKobo: 10_000_000, stock: 20, images: ['https://cdn.karta.test/a.jpg'] })
  await v.c.post(`/api/vendor/listings/${lid}/submit`); await admin.post(`/api/admin/listings/${lid}/review`, { decision: 'approve' })
  return { v, lid: lid as string }
}
async function paidOrder(items: { lid: string }[]) {
  const b = await signUp(h, { name: 'Chidinma Okafor' }); await verify(h, b.c, 'phone', b.u.phone as string)
  const o = (await b.c.post('/api/orders', { lines: items.map((i) => ({ listingId: i.lid, qty: 1 })), ship })).body
  const p = (await b.c.post('/api/payments/initialize', { orderId: o.id, returnUrl: `${ORIGIN}/x` })).body
  ps.results.set(p.reference, { status: 'success', amountKobo: o.totalKobo, currency: 'NGN', reference: p.reference })
  await b.c.get(`/api/payments/verify/${p.reference}`)
  return { b, o }
}
async function deliver(v: { c: Client }, b: { u: { phone?: string | null } }, number: string) {
  const vo = ((await v.c.get('/api/vendor/orders')).body.orders as { id: string; number: string }[]).find((x) => x.number === number)!
  for (let i = 0; i < 3; i++) await v.c.post(`/api/vendor/orders/${vo.id}/advance`)
  const job = ((await admin.get('/api/admin/deliveries?status=unassigned')).body.deliveries as { id: string; orderNumber: string }[]).find((x) => x.orderNumber === number)!
  await admin.post(`/api/admin/deliveries/${job.id}/assign`, { driverId, scheduledFor: new Date(h.deps.clock.now()).toISOString().slice(0, 10) })
  for (let i = 0; i < 3; i++) await driver.post(`/api/logistics/deliveries/${job.id}/advance`)
  await driver.post(`/api/logistics/deliveries/${job.id}/complete`, { code: h.notifier.last(b.u.phone as string)!.code, recipientName: 'Chidinma' })
}
const review = (c: Client, orderId: string, targetId: string, over: object = {}) => c.post('/api/reviews', { orderId, target: 'vendor', targetId, rating: 5, body: 'The sofa arrived exactly as pictured and is beautifully made.', ...over })

describe('who can review', () => {
  it('only after delivery, only the customer who bought it, once per vendor', async () => {
    const { v, lid } = await vendor('Review Shop'); const { b, o } = await paidOrder([{ lid }])
    assert.equal((await review(b.c, o.id, v.user.id)).status, 403, 'not delivered yet')
    await deliver(v, b, o.number)
    const stranger = await signUp(h)
    assert.equal((await review(stranger.c, o.id, v.user.id)).status, 404, 'someone else’s order looks missing')
    assert.equal((await review(v.c, o.id, v.user.id)).status, 403, 'vendors cannot review')
    assert.equal((await h.client().post('/api/reviews', {})).status, 401)
    const ok = await review(b.c, o.id, v.user.id)
    assert.equal(ok.status, 201); assert.equal(ok.body.authorLabel, 'Chidinma O.'); assert.equal(ok.body.targetName, 'Review Shop')
    assert.equal((await review(b.c, o.id, v.user.id, { body: 'A second review of the very same order.' })).status, 409)
  })
  it('only vendors that were really part of the order, and only the real delivery partner', async () => {
    const a = await vendor('Shop A'), c = await vendor('Shop C'); const { b, o } = await paidOrder([{ lid: a.lid }])
    await deliver(a.v, b, o.number)
    assert.equal((await review(b.c, o.id, c.v.user.id)).status, 422, 'Shop C was not in this order')
    assert.equal((await review(b.c, o.id, 'someone-else', { target: 'logistics' })).status, 422)
    assert.equal((await review(b.c, o.id, 'karta-logistics', { target: 'logistics', body: 'The driver was polite and careful with the sofa.' })).status, 201)
  })
  it('a two-vendor order: each vendor can be reviewed only once THEIR part is delivered', async () => {
    const a = await vendor('Two A'), c = await vendor('Two C'); const { b, o } = await paidOrder([{ lid: a.lid }, { lid: c.lid }])
    const nums = ((await a.v.c.get('/api/vendor/orders')).body.orders as { number: string }[]).map((x) => x.number)
    await deliver(a.v, b, nums[0]!)
    assert.equal((await review(b.c, o.id, a.v.user.id)).status, 201)
    assert.equal((await review(b.c, o.id, c.v.user.id)).status, 403, 'the other vendor has not delivered')
  })
  it('validates the rating and the text, and keeps contact details out', async () => {
    const { v, lid } = await vendor('Valid Shop'); const { b, o } = await paidOrder([{ lid }]); await deliver(v, b, o.number)
    assert.equal((await review(b.c, o.id, v.user.id, { rating: 0 })).status, 422)
    assert.equal((await review(b.c, o.id, v.user.id, { rating: 6 })).status, 422)
    assert.equal((await review(b.c, o.id, v.user.id, { body: 'short' })).status, 422)
    assert.equal((await review(b.c, o.id, v.user.id, { body: 'Great piece, call me on 08031234567 for more details' })).status, 422)
  })
})

describe('what people see', () => {
  it('the public list shows published reviews with no email, order or account id', async () => {
    const { v, lid } = await vendor('Public Shop'); const { b, o } = await paidOrder([{ lid }]); await deliver(v, b, o.number)
    const r = (await review(b.c, o.id, v.user.id)).body
    const list = (await h.client().get('/api/reviews')).body.reviews as { id: string }[]
    assert.ok(list.some((x) => x.id === r.id))
    const raw = JSON.stringify(list)
    assert.ok(!raw.includes(b.u.email) && !raw.includes(o.id) && !raw.includes('authorId') && !raw.includes('author_id'))
    const mine = (await b.c.get('/api/reviews/mine')).body.reviews as { orderId: string }[]
    assert.equal(mine[0]!.orderId, o.id)
    assert.equal((await v.c.get('/api/reviews/mine')).status, 403)
  })
})

describe('moderation', () => {
  it('only staff hide, reply (once) and restore; hiding needs a reason and removes it from the public list', async () => {
    const { v, lid } = await vendor('Moderated Shop'); const { b, o } = await paidOrder([{ lid }]); await deliver(v, b, o.number)
    const r = (await review(b.c, o.id, v.user.id)).body
    for (const c of [v.c, b.c]) { assert.equal((await c.post(`/api/admin/reviews/${r.id}/hide`, { reason: 'I do not like it' })).status, 403); assert.equal((await c.post(`/api/admin/reviews/${r.id}/reply`, { body: 'Thanks for nothing' })).status, 403) }
    assert.equal((await admin.post(`/api/admin/reviews/${r.id}/hide`, { reason: 'no' })).status, 422)
    const hidden = await admin.post(`/api/admin/reviews/${r.id}/hide`, { reason: 'Contains a personal attack' })
    assert.equal(hidden.body.status, 'hidden'); assert.equal(hidden.body.hiddenReason, 'Contains a personal attack')
    assert.ok(!((await h.client().get('/api/reviews')).body.reviews as { id: string }[]).some((x) => x.id === r.id))
    assert.equal(((await b.c.get('/api/reviews/mine')).body.reviews as unknown[]).length >= 1, true, 'the author still sees their own')
    assert.equal((await admin.post(`/api/admin/reviews/${r.id}/unhide`)).body.status, 'published')
    assert.equal((await admin.post(`/api/admin/reviews/${r.id}/reply`, { body: 'Thank you for choosing Karta.' })).status, 200)
    assert.equal((await admin.post(`/api/admin/reviews/${r.id}/reply`, { body: 'A second reply to the same review.' })).status, 409)
    assert.equal(((await h.client().get('/api/reviews')).body.reviews as { id: string; reply?: { body: string } }[]).find((x) => x.id === r.id)!.reply!.body, 'Thank you for choosing Karta.')
    assert.equal((await admin.get('/api/admin/reviews')).status, 200)
    assert.equal((await b.c.get('/api/admin/reviews')).status, 403)
  })
})
