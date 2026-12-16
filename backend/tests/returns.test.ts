import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

import { insertUser } from '../src/modules/auth/users.ts'
import { hashPassword, newId } from '../src/platform/crypto.ts'
import type { PaystackClient, PaystackVerify } from '../src/platform/paystack.ts'
import { ORIGIN, PASSWORD, signUp, start, uniqueEmail, verify, type Client, type Harness } from './harness.ts'

class FakePaystack implements PaystackClient {
  results = new Map<string, PaystackVerify>()
  refunds: { reference: string; amountKobo: number }[] = []
  failRefunds = false
  async initialize(i: { reference: string }) { return { authorizationUrl: `https://x.test/${i.reference}`, reference: i.reference } }
  async verify(reference: string) { return this.results.get(reference) ?? { status: 'pending' as const, amountKobo: 0, currency: 'NGN', reference } }
  async refund(i: { reference: string; amountKobo: number }) {
    await new Promise((r) => setTimeout(r, 15)) // gives a second click time to arrive
    if (this.failRefunds) return { status: 'failed' as const }
    this.refunds.push(i); return { status: 'completed' as const }
  }
}
let h: Harness, ps: FakePaystack, admin: Client, driver: Client, driverId: string
const ship = { state: 'FCT (Abuja)', city: 'Abuja', address: '12 Example Street, Wuse' }
const PHOTO = 'https://cdn.karta.test/damage.jpg'
const DAY = 86_400_000

before(async () => {
  ps = new FakePaystack(); h = await start({ PAYSTACK_SECRET_KEY: 'sk_test_abc123' }, { paystack: ps }); admin = await h.makeAdmin()
  const email = uniqueEmail('driver'); driverId = newId()
  insertUser(h.deps.db, { id: driverId, email, name: 'Driver Dan', role: 'logistics', passwordHash: await hashPassword(PASSWORD, h.deps.config.scryptN), emailVerifiedAt: new Date().toISOString(), now: new Date().toISOString() })
  driver = h.client(); await driver.post('/api/auth/login', { email, password: PASSWORD })
})
after(async () => { await h.close() })

async function vendor(name: string) {
  const v = await signUp(h, { role: 'vendor', businessName: name })
  h.deps.db.prepare('INSERT INTO vendor_applications (id,user_id,status,business,contact,payout,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(`app_${v.user.id}`, v.user.id, 'approved', '{}', '{}', JSON.stringify({ bankName: 'GTBank', accountNumber: '0123456789', accountName: 'Ade' }), new Date().toISOString(), new Date().toISOString())
  return v
}
async function listing(v: { c: Client }, name = 'Walnut sofa') {
  const id = (await v.c.post('/api/vendor/listings', { name })).body.id
  await v.c.put(`/api/vendor/listings/${id}`, { categoryId: 'sofas', room: 'living', description: 'A three-seater curved sofa with solid walnut legs and a washable linen cover.', material: 'Walnut', dimensions: '210 × 95 cm', priceKobo: 10_000_000, stock: 50, images: ['https://cdn.karta.test/a.jpg'] })
  await v.c.post(`/api/vendor/listings/${id}/submit`); await admin.post(`/api/admin/listings/${id}/review`, { decision: 'approve' })
  return id as string
}
/** A customer's order, paid and (optionally) delivered `ageDays` days ago. */
async function order(lines: { listingId: string; qty: number }[], opts: { deliver?: boolean; ageDays?: number; vendors?: { c: Client }[] } = {}) {
  const b = await signUp(h, { name: 'Chidinma Okafor' }); await verify(h, b.c, 'phone', b.u.phone as string)
  const o = (await b.c.post('/api/orders', { lines, ship })).body
  const p = (await b.c.post('/api/payments/initialize', { orderId: o.id, returnUrl: `${ORIGIN}/x` })).body
  ps.results.set(p.reference, { status: 'success', amountKobo: o.totalKobo, currency: 'NGN', reference: p.reference })
  await b.c.get(`/api/payments/verify/${p.reference}`)
  if (opts.deliver !== false) {
    for (const v of opts.vendors ?? []) {
      const vo = ((await v.c.get('/api/vendor/orders')).body.orders as { id: string; number: string }[]).find((x) => x.number.startsWith(o.number))!
      for (let i = 0; i < 3; i++) await v.c.post(`/api/vendor/orders/${vo.id}/advance`)
      const job = ((await admin.get('/api/admin/deliveries?status=unassigned')).body.deliveries as { id: string; orderNumber: string }[]).find((x) => x.orderNumber === vo.number)!
      await admin.post(`/api/admin/deliveries/${job.id}/assign`, { driverId, scheduledFor: new Date(h.deps.clock.now()).toISOString().slice(0, 10) })
      for (let i = 0; i < 3; i++) await driver.post(`/api/logistics/deliveries/${job.id}/advance`)
      await driver.post(`/api/logistics/deliveries/${job.id}/complete`, { code: h.notifier.last(b.u.phone as string)!.code, recipientName: 'Chidinma' })
      h.deps.db.prepare('UPDATE vendor_orders SET delivered_at = ? WHERE id = ?').run(new Date(Date.now() - (opts.ageDays ?? 1) * DAY).toISOString(), vo.id)
    }
  }
  return { b, o, reference: p.reference as string }
}
const ask = (c: Client, orderId: string, listingId: string, over: object = {}) =>
  c.post('/api/returns', { orderId, items: [{ listingId, qty: 1 }], reason: 'damaged', details: 'The leg arrived cracked in two places.', photos: [PHOTO], ...over })
const net = async (v: { c: Client }, number: string) => ((await v.c.get('/api/vendor/orders')).body.orders as { number: string; netEarningKobo: number; subtotalKobo: number }[]).find((x) => x.number.startsWith(number))!

describe('who can ask for a return, and when', () => {
  it('only the customer, only after delivery, only within 7 days', async () => {
    const v = await vendor('Eligible Shop'); const lid = await listing(v)
    const undelivered = await order([{ listingId: lid, qty: 1 }], { deliver: false })
    assert.equal((await ask(undelivered.b.c, undelivered.o.id, lid)).status, 403, 'not delivered')
    const ok = await order([{ listingId: lid, qty: 1 }], { vendors: [v] })
    const stranger = await signUp(h)
    assert.equal((await ask(stranger.c, ok.o.id, lid)).status, 404, 'someone else’s order looks missing')
    assert.equal((await ask(v.c, ok.o.id, lid)).status, 403, 'vendors cannot start returns')
    assert.equal((await h.client().post('/api/returns', {})).status, 401)
    const r = await ask(ok.b.c, ok.o.id, lid)
    assert.equal(r.status, 201); assert.equal(r.body.status, 'requested'); assert.match(r.body.number, /^RET-\d+$/)
    const old = await order([{ listingId: lid, qty: 1 }], { vendors: [v], ageDays: 8 })
    assert.equal((await ask(old.b.c, old.o.id, lid)).status, 403, 'the window has closed')
  })
  it('validates reason, details, photos and quantities', async () => {
    const v = await vendor('Rules Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 2 }], { vendors: [v] })
    assert.equal((await ask(b.c, o.id, lid, { details: 'bad' })).status, 422)
    assert.equal((await ask(b.c, o.id, lid, { reason: 'other', details: 'Too short for other' })).status, 422, '"other" needs 20 characters')
    assert.equal((await ask(b.c, o.id, lid, { photos: [] })).status, 422, 'a fault needs a photo')
    assert.equal((await ask(b.c, o.id, lid, { photos: ['data:image/png;base64,AAAA'] })).status, 422, 'photos must be ours')
    assert.equal((await ask(b.c, o.id, lid, { photos: [PHOTO, PHOTO, PHOTO, PHOTO] })).status, 422)
    assert.equal((await ask(b.c, o.id, lid, { items: [{ listingId: lid, qty: 3 }] })).status, 422, 'more than bought')
    assert.equal((await ask(b.c, o.id, 'nothing')).status, 422)
    assert.equal((await ask(b.c, o.id, lid, { reason: 'other', details: 'I simply changed my mind about the colour.', photos: [] })).status, 201, 'no photo needed when it is not a fault')
    assert.equal((await ask(b.c, o.id, lid, { items: [{ listingId: lid, qty: 2 }] })).status, 422, 'one is already being returned')
  })
  it('one request is about one vendor', async () => {
    const a = await vendor('Vendor A'), c = await vendor('Vendor C'); const la = await listing(a), lc = await listing(c)
    const { b, o } = await order([{ listingId: la, qty: 1 }, { listingId: lc, qty: 1 }], { vendors: [a, c] })
    assert.equal((await ask(b.c, o.id, la, { items: [{ listingId: la, qty: 1 }, { listingId: lc, qty: 1 }] })).status, 422)
    assert.equal((await ask(b.c, o.id, la)).status, 201)
    assert.equal((await ask(b.c, o.id, lc)).status, 201)
  })
})

describe('the decisions, and who sees what', () => {
  it('vendor approves → Karta confirms receipt → refund; the vendor’s reasons stay with Karta', async () => {
    const v = await vendor('Flow Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 1 }], { vendors: [v] })
    const r = (await ask(b.c, o.id, lid)).body
    const other = await vendor('Other Shop')
    assert.equal((await other.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'approve' })).status, 404, 'not their sale')
    assert.equal((await b.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'approve' })).status, 403)
    const seen = (await v.c.get('/api/vendor/returns')).body.returns[0]
    assert.equal(seen.customerLabel, 'Chidinma O.'); assert.ok(!JSON.stringify(seen).includes(b.u.email))
    assert.equal((await v.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'approve', note: 'Sorry about the damage, please send it back.' })).body.status, 'approved')
    assert.equal((await v.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'reject', note: 'Changing my mind later on.' })).status, 409, 'already answered')
    for (const c of [b.c, v.c]) { assert.equal((await c.post(`/api/admin/returns/${r.id}/received`)).status, 403); assert.equal((await c.post(`/api/admin/returns/${r.id}/refund`)).status, 403) }
    assert.equal((await admin.post(`/api/admin/returns/${r.id}/refund`)).status, 409, 'not received yet')
    assert.equal((await admin.post(`/api/admin/returns/${r.id}/received`)).body.status, 'received')
    const done = await admin.post(`/api/admin/returns/${r.id}/refund`)
    assert.equal(done.status, 200); assert.equal(done.body.status, 'refunded'); assert.equal(done.body.refund.amountKobo, 10_000_000 + 1_500_000, 'whole order + a fault: the delivery fee comes back too')
    assert.equal(done.body.refund.includesDelivery, true)
    assert.equal((await b.c.get(`/api/orders/${o.id}`)).body.refundedKobo, 11_500_000)
  })
  it('the vendor’s decline reason is hidden from the customer, and the customer’s escalation from the vendor', async () => {
    const v = await vendor('Privacy Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 1 }], { vendors: [v] })
    const r = (await ask(b.c, o.id, lid)).body
    assert.equal((await v.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'reject', note: 'VENDORSECRET the customer scratched it' })).body.status, 'rejected')
    const cust = (await b.c.get(`/api/returns/${r.id}`)).body
    assert.ok(!JSON.stringify(cust).includes('VENDORSECRET'), 'neither the note nor the timeline shows it')
    assert.equal((await b.c.post(`/api/returns/${r.id}/escalate`, { note: 'short' })).status, 422)
    assert.equal((await b.c.post(`/api/returns/${r.id}/escalate`, { note: 'CUSTOMERSECRET it was damaged when it arrived' })).body.status, 'escalated')
    const vend = (await v.c.get('/api/vendor/returns')).body.returns[0]
    assert.ok(!JSON.stringify(vend).includes('CUSTOMERSECRET'))
    const staff = (await admin.get('/api/admin/returns')).body.returns.find((x: { id: string }) => x.id === r.id)
    assert.ok(JSON.stringify(staff).includes('VENDORSECRET') && JSON.stringify(staff).includes('CUSTOMERSECRET'), 'Karta sees both sides')
    assert.equal(staff.customerEmail, b.u.email)
  })
  it('escalation: only a declined return, then Karta upholds (→ approved) or dismisses (→ closed)', async () => {
    const v = await vendor('Escalation Shop'); const lid = await listing(v)
    const one = await order([{ listingId: lid, qty: 1 }], { vendors: [v] }); const two = await order([{ listingId: lid, qty: 1 }], { vendors: [v] })
    const a = (await ask(one.b.c, one.o.id, lid)).body, c = (await ask(two.b.c, two.o.id, lid)).body
    assert.equal((await one.b.c.post(`/api/returns/${a.id}/escalate`, { note: 'I want this looked at please' })).status, 409, 'not declined')
    for (const id of [a.id, c.id]) await v.c.post(`/api/vendor/returns/${id}/decide`, { decision: 'reject', note: 'Not covered by our policy.' })
    await one.b.c.post(`/api/returns/${a.id}/escalate`, { note: 'It was damaged when it arrived' }); await two.b.c.post(`/api/returns/${c.id}/escalate`, { note: 'It was damaged when it arrived' })
    assert.equal((await one.b.c.post(`/api/admin/returns/${a.id}/decide`, { decision: 'uphold', note: 'Photos are clear' })).status, 403)
    assert.equal((await admin.post(`/api/admin/returns/${a.id}/decide`, { decision: 'uphold', note: 'short' })).status, 422)
    assert.equal((await admin.post(`/api/admin/returns/${a.id}/decide`, { decision: 'uphold', note: 'The photos clearly show damage.' })).body.status, 'approved')
    assert.equal((await admin.post(`/api/admin/returns/${c.id}/decide`, { decision: 'dismiss', note: 'No evidence of damage was provided.' })).body.status, 'closed')
    assert.equal((await admin.post(`/api/admin/returns/${a.id}/decide`, { decision: 'dismiss', note: 'Trying to change my mind.' })).status, 409)
  })
  it('a customer can cancel only while it is waiting for the vendor, and the items become returnable again', async () => {
    const v = await vendor('Cancel Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 1 }], { vendors: [v] })
    const r = (await ask(b.c, o.id, lid)).body
    assert.equal((await ask(b.c, o.id, lid)).status, 422, 'already being returned')
    assert.equal((await b.c.post(`/api/returns/${r.id}/cancel`)).body.status, 'closed')
    assert.equal((await ask(b.c, o.id, lid)).status, 201)
    const r2 = ((await b.c.get('/api/returns')).body.returns as { id: string; status: string }[]).find((x) => x.status === 'requested')!
    await v.c.post(`/api/vendor/returns/${r2.id}/decide`, { decision: 'approve' })
    assert.equal((await b.c.post(`/api/returns/${r2.id}/cancel`)).status, 409)
  })
})

describe('the money', () => {
  it('refunds the price of the items; the delivery fee only when it is a fault AND the whole order is back, and only once', async () => {
    const v = await vendor('Money Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 2 }], { vendors: [v] })
    const refund = async (reason: string, qty: number) => {
      const r = (await ask(b.c, o.id, lid, { items: [{ listingId: lid, qty }], reason, details: 'The cover arrived with a large stain.', photos: reason === 'other' ? [] : [PHOTO] })).body
      await v.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'approve' }); await admin.post(`/api/admin/returns/${r.id}/received`)
      return (await admin.post(`/api/admin/returns/${r.id}/refund`)).body
    }
    const first = await refund('damaged', 1)
    assert.equal(first.refund.amountKobo, 10_000_000); assert.equal(first.refund.includesDelivery, false, 'only half the order is back')
    const second = await refund('damaged', 1)
    assert.equal(second.refund.amountKobo, 10_000_000 + 1_500_000); assert.equal(second.refund.includesDelivery, true)
    assert.equal((await b.c.get(`/api/orders/${o.id}`)).body.refundedKobo, 21_500_000)
    assert.deepEqual(ps.refunds.slice(-2).map((x) => x.amountKobo), [10_000_000, 11_500_000])
  })
  it('a change of mind never earns back the delivery fee', async () => {
    const v = await vendor('Mind Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 1 }], { vendors: [v] })
    const r = (await ask(b.c, o.id, lid, { reason: 'other', details: 'I simply changed my mind about the colour.', photos: [] })).body
    await v.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'approve' }); await admin.post(`/api/admin/returns/${r.id}/received`)
    assert.equal((await admin.post(`/api/admin/returns/${r.id}/refund`)).body.refund.amountKobo, 10_000_000)
  })
  it('a double click pays once; a refusal from Paystack lets staff try again', async () => {
    const v = await vendor('Double Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 1 }], { vendors: [v] })
    const r = (await ask(b.c, o.id, lid)).body
    await v.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'approve' }); await admin.post(`/api/admin/returns/${r.id}/received`)
    ps.failRefunds = true
    assert.equal((await admin.post(`/api/admin/returns/${r.id}/refund`)).status, 502)
    ps.failRefunds = false
    const before = ps.refunds.length
    const [x, y] = await Promise.all([admin.post(`/api/admin/returns/${r.id}/refund`), admin.post(`/api/admin/returns/${r.id}/refund`)])
    assert.deepEqual([x.status, y.status].sort(), [200, 409])
    assert.equal(ps.refunds.length - before, 1, 'Paystack was asked once')
    assert.equal((await admin.post(`/api/admin/returns/${r.id}/refund`)).status, 409, 'and never again')
  })
  it('the vendor keeps only what they should: earnings drop by the returned items, and payouts follow', async () => {
    const v = await vendor('Earnings Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 2 }], { vendors: [v], ageDays: 1 })
    assert.equal((await net(v, o.number)).netEarningKobo, 18_000_000)
    const r = (await ask(b.c, o.id, lid)).body
    assert.equal(r.status, 'requested')
    // a week passes: the delivery is now old enough to be paid out, but the return is still open, so it is held
    h.deps.db.prepare('UPDATE vendor_orders SET delivered_at = ? WHERE order_id = ?').run(new Date(Date.now() - 9 * DAY).toISOString(), o.id)
    const due = async () => ((await admin.get('/api/admin/payouts/due')).body.vendors as { vendorId: string; amountKobo: number; heldForReview: { reason: string }[] }[]).find((x) => x.vendorId === v.user.id)
    assert.match((await due())!.heldForReview[0]!.reason, /return is still open/)
    assert.equal((await due())!.amountKobo, 0)
    await v.c.post(`/api/vendor/returns/${r.id}/decide`, { decision: 'approve' }); await admin.post(`/api/admin/returns/${r.id}/received`); await admin.post(`/api/admin/returns/${r.id}/refund`)
    const after = await net(v, o.number)
    assert.equal(after.subtotalKobo, 10_000_000); assert.equal(after.netEarningKobo, 9_000_000)
    assert.equal((await due())!.amountKobo, 9_000_000, 'the payout is the reduced amount, no longer held')
    assert.equal((await admin.post('/api/admin/payouts', { vendorId: v.user.id })).status, 201)
  })
  it('a refund after the vendor was already paid is flagged so staff can recover it', async () => {
    const v = await vendor('Late Shop'); const lid = await listing(v)
    const { b, o } = await order([{ listingId: lid, qty: 1 }], { vendors: [v], ageDays: 6 })
    const r = (await ask(b.c, o.id, lid)).body
    h.deps.db.prepare("UPDATE returns SET status = 'received' WHERE id = ?").run(r.id)
    // pretend this delivery was already paid out
    h.deps.db.prepare("INSERT INTO payouts (id,reference,vendor_id,amount_kobo,status,bank_name,account_number,account_name,created_by,created_at) VALUES ('po-fake','PAY-FAKE',?,1,'paid','x','0123456789','x',?,'2026-01-01')").run(v.user.id, v.user.id)
    h.deps.db.prepare('UPDATE vendor_orders SET payout_id = ? WHERE order_id = ?').run('po-fake', o.id)
    assert.equal((await admin.post(`/api/admin/returns/${r.id}/refund`)).status, 200)
    assert.ok(h.deps.db.prepare("SELECT 1 FROM audit_log WHERE action = 'return.refund_after_payout'").get())
    assert.equal((await net(v, o.number)).subtotalKobo, 10_000_000, 'the paid-out amount is left alone')
  })
})
