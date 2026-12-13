import type { Deps } from '../../deps.ts'
import { iso } from '../../platform/clock.ts'
import { newId, randomDigits, randomToken, safeEqual, sha256 } from '../../platform/crypto.ts'
import { all, get, run, tx } from '../../platform/db.ts'
import { conflict, invalid, notFound, unprocessable } from '../../platform/errors.ts'
import { requireRole, staffOnly, type Router } from '../../platform/http.ts'
import { oneOf, optional, parse, str } from '../../platform/validate.ts'
import { audit } from '../audit/audit.ts'
import { isOurImage } from '../uploads/routes.ts'
import { moveVendorOrder } from './fulfilment.ts'

export type DeliveryStatus = 'unassigned' | 'assigned' | 'picked_up' | 'in_transit' | 'out_for_delivery' | 'delivered' | 'failed'
export const FAILURE_REASONS = ['customer_unreachable', 'wrong_address', 'customer_refused', 'damaged_in_transit', 'other'] as const
const NEXT: Partial<Record<DeliveryStatus, DeliveryStatus>> = { assigned: 'picked_up', picked_up: 'in_transit', in_transit: 'out_for_delivery', failed: 'out_for_delivery' }
const MAX_WRONG_CODES = 5
const DAY = 86_400_000

interface Row {
  id: string; vendor_order_id: string; driver_id: string | null; status: DeliveryStatus; scheduled_for: string | null; assigned_at: string | null
  handling_note: string | null; attempts: number; failure_reason: string | null; failure_note: string | null; code_hash: string | null; code_salt: string | null
  code_wrong: number; proof_recipient: string | null; proof_note: string | null; proof_photo: string | null; delivered_at: string | null; created_at: string; updated_at: string
}

/** Called when a vendor marks an order ready: the delivery job exists, waiting for Karta to assign a driver. */
export function createDelivery(deps: Deps, vendorOrderId: string): void {
  const at = iso(deps.clock.now())
  const id = newId()
  const made = run(deps.db, "INSERT OR IGNORE INTO deliveries (id,vendor_order_id,status,created_at,updated_at) VALUES (?,?, 'unassigned', ?, ?)", id, vendorOrderId, at, at)
  if (made.changes) run(deps.db, "INSERT INTO delivery_events (id,delivery_id,status,at) VALUES (?,?,'unassigned',?)", newId(), id, at)
}

/**
 * Delivery jobs. Karta operations give each job to a driver; the driver moves it along and, on arrival, enters the
 * code the CUSTOMER received by SMS. The code is checked on the server and never reaches the driver's phone,
 * so a driver cannot mark an order delivered without the customer.
 */
export function deliveryRoutes(router: Router, deps: Deps) {
  const { db, clock } = deps
  const now = () => iso(clock.now())

  const event = (id: string, status: string, by: string | null, note?: string) =>
    run(db, 'INSERT INTO delivery_events (id,delivery_id,status,at,by_user_id,note) VALUES (?,?,?,?,?,?)', newId(), id, status, now(), by, note ?? null)

  /** Everything a job needs to show. The driver and staff see contact details; nobody sees the code. */
  function dto(d: Row) {
    const vo = get<{ id: string; order_id: string; vendor_id: string; number: string }>(db, 'SELECT id,order_id,vendor_id,number FROM vendor_orders WHERE id = ?', d.vendor_order_id)!
    const o = get<{ ship_state: string; ship_city: string; ship_address: string; customer_id: string }>(db, 'SELECT ship_state,ship_city,ship_address,customer_id FROM orders WHERE id = ?', vo.order_id)!
    const cust = get<{ name: string; phone: string | null }>(db, 'SELECT name,phone FROM users WHERE id = ?', o.customer_id)
    const vendor = get<{ business_name: string | null; phone: string | null }>(db, 'SELECT business_name,phone FROM users WHERE id = ?', vo.vendor_id)
    const app = get<{ business: string; contact: string }>(db, 'SELECT business,contact FROM vendor_applications WHERE user_id = ?', vo.vendor_id)
    const biz = app ? (JSON.parse(app.business) as { address?: string; city?: string; state?: string }) : {}
    const contact = app ? (JSON.parse(app.contact) as { phone?: string }) : {}
    const lines = all<{ name: string; qty: number; assembly_qty: number }>(db, 'SELECT name,qty,assembly_qty FROM order_lines WHERE order_id = ? AND vendor_id = ?', vo.order_id, vo.vendor_id)
    const driver = d.driver_id ? get<{ name: string; email: string }>(db, 'SELECT name,email FROM users WHERE id = ?', d.driver_id) : undefined
    return {
      id: d.id, orderNumber: vo.number, status: d.status,
      vendorName: vendor?.business_name ?? 'Vendor', pickupAddress: [biz.address, biz.city, biz.state].filter(Boolean).join(', '), pickupPhone: contact.phone ?? vendor?.phone ?? '',
      customerName: cust?.name ?? 'Customer', customerPhone: cust?.phone ?? '', dropoffAddress: o.ship_address, city: o.ship_city, state: o.ship_state,
      items: lines.map((l) => `${l.name} × ${l.qty}`), assemblyRequested: lines.some((l) => l.assembly_qty > 0), handlingNote: d.handling_note ?? undefined,
      scheduledFor: d.scheduled_for, assignedAt: d.assigned_at, attempts: d.attempts,
      failureReason: d.failure_reason ?? undefined, failureNote: d.failure_note ?? undefined,
      proof: d.status === 'delivered' && d.delivered_at ? { recipientName: d.proof_recipient, note: d.proof_note ?? undefined, photo: d.proof_photo ?? undefined, deliveredAt: d.delivered_at } : undefined,
      driverId: d.driver_id, driverName: driver?.name,
      events: all<{ status: DeliveryStatus; at: string; note: string | null }>(db, 'SELECT status,at,note FROM delivery_events WHERE delivery_id = ? ORDER BY at, rowid', d.id).map((e) => ({ status: e.status, at: e.at, note: e.note ?? undefined })),
    }
  }
  const reload = (id: string) => get<Row>(db, 'SELECT * FROM deliveries WHERE id = ?', id) as Row

  /** A fresh code for the customer. Only its hash is stored. A failed text never blocks the driver: staff can resend. */
  async function sendCode(d: Row, by: string | null): Promise<void> {
    const code = randomDigits(6)
    const salt = randomToken(8)
    run(db, 'UPDATE deliveries SET code_hash = ?, code_salt = ?, code_wrong = 0, updated_at = ? WHERE id = ?', sha256(`${salt}:${code}`), salt, now(), d.id)
    const vo = get<{ order_id: string }>(db, 'SELECT order_id FROM vendor_orders WHERE id = ?', d.vendor_order_id)!
    const phone = get<{ phone: string | null }>(db, 'SELECT u.phone FROM orders o JOIN users u ON u.id = o.customer_id WHERE o.id = ?', vo.order_id)?.phone
    if (!phone) { audit(deps, null, { actor: { id: by ?? 'system', role: by ? 'logistics' : 'system' }, action: 'delivery.code_not_sent', entityType: 'delivery', entityId: d.id, meta: { reason: 'no phone number' } }); return }
    try {
      await deps.notifier.send({ channel: 'sms', to: phone, template: 'delivery_code', code })
    } catch (e) {
      deps.log.log('error', 'delivery code not sent', { delivery: d.id, reason: e instanceof Error ? e.message : 'unknown' })
      audit(deps, null, { actor: { id: by ?? 'system', role: 'system' }, action: 'delivery.code_not_sent', entityType: 'delivery', entityId: d.id, meta: { reason: 'sms failed' } })
    }
  }

  /* ---------------------------------- staff ---------------------------------- */
  router.get('/api/admin/deliveries', staffOnly, (ctx) => {
    const status = ctx.query.get('status')
    return { deliveries: all<Row>(db, 'SELECT * FROM deliveries ORDER BY updated_at DESC LIMIT 300').filter((d) => !status || d.status === status).map(dto) }
  })

  router.post('/api/admin/deliveries/:id/assign', staffOnly, (ctx) => {
    const b = parse({ driverId: str({ min: 1, max: 64 }), scheduledFor: str({ pattern: /^\d{4}-\d{2}-\d{2}$/, message: 'Pick a delivery date.' }), handlingNote: optional(str({ max: 200 })) }, ctx.body)
    const day = Date.parse(`${b.scheduledFor}T00:00:00Z`)
    const today = Date.parse(`${new Date(clock.now()).toISOString().slice(0, 10)}T00:00:00Z`)
    if (!Number.isFinite(day) || day < today || day > today + 30 * DAY) throw unprocessable('scheduledFor', 'Choose a date from today to 30 days ahead.')
    return tx(db, () => {
      const d = get<Row>(db, 'SELECT * FROM deliveries WHERE id = ?', ctx.params.id as string)
      if (!d) throw notFound('Delivery not found.')
      if (!['unassigned', 'assigned', 'failed'].includes(d.status)) throw conflict('already_moving', 'This delivery is already on the road, so it can’t be reassigned.')
      const driver = get<{ id: string; disabled_at: string | null }>(db, "SELECT id, disabled_at FROM users WHERE id = ? AND role = 'logistics' AND deleted_at IS NULL", b.driverId)
      if (!driver) throw unprocessable('driverId', 'Choose a driver.')
      if (driver.disabled_at) throw unprocessable('driverId', 'That driver’s account is deactivated.')
      run(db, "UPDATE deliveries SET driver_id = ?, status = 'assigned', scheduled_for = ?, assigned_at = ?, handling_note = ?, failure_reason = NULL, failure_note = NULL, updated_at = ? WHERE id = ?", driver.id, b.scheduledFor, now(), b.handlingNote ?? null, now(), d.id)
      event(d.id, 'assigned', ctx.user!.id, d.driver_id && d.driver_id !== driver.id ? 'Reassigned' : undefined)
      audit(deps, ctx, { action: 'delivery.assigned', entityType: 'delivery', entityId: d.id, meta: { driverId: driver.id, scheduledFor: b.scheduledFor } })
      return dto(reload(d.id))
    })
  })

  /** The customer lost or never got the text, or the driver was locked out by wrong guesses. */
  router.post('/api/admin/deliveries/:id/resend-code', staffOnly, async (ctx) => {
    const d = get<Row>(db, 'SELECT * FROM deliveries WHERE id = ?', ctx.params.id as string)
    if (!d) throw notFound('Delivery not found.')
    if (d.status !== 'out_for_delivery') throw conflict('not_arrived', 'A code is only sent once the driver is arriving.')
    await sendCode(d, ctx.user!.id)
    audit(deps, ctx, { action: 'delivery.code_resent', entityType: 'delivery', entityId: d.id })
    return { sent: true }
  })

  /* ---------------------------------- driver --------------------------------- */
  const driverOnly = requireRole('logistics')
  const mine = (id: string, userId: string) => {
    const d = get<Row>(db, 'SELECT * FROM deliveries WHERE id = ?', id)
    // Someone else's job looks exactly like a missing one.
    if (!d || d.driver_id !== userId) throw notFound('Delivery not found.')
    return d
  }

  router.get('/api/logistics/deliveries', driverOnly, (ctx) =>
    ({ deliveries: all<Row>(db, 'SELECT * FROM deliveries WHERE driver_id = ? ORDER BY scheduled_for, assigned_at LIMIT 300', ctx.user!.id).map(dto) }))
  router.get('/api/logistics/deliveries/:id', driverOnly, (ctx) => dto(mine(ctx.params.id as string, ctx.user!.id)))

  /** assigned → picked up → in transit → out for delivery (and retry after a failed attempt). */
  router.post('/api/logistics/deliveries/:id/advance', driverOnly, async (ctx) => {
    const d0 = mine(ctx.params.id as string, ctx.user!.id)
    const to = NEXT[d0.status]
    if (!to) throw conflict('no_next_step', 'There is no next step for this delivery.')
    tx(db, () => {
      run(db, "UPDATE deliveries SET status = ?, updated_at = ?, failure_reason = CASE WHEN status = 'failed' THEN NULL ELSE failure_reason END, failure_note = CASE WHEN status = 'failed' THEN NULL ELSE failure_note END WHERE id = ?", to, now(), d0.id)
      event(d0.id, to, ctx.user!.id)
      // Collecting the goods is when the vendor's order leaves the vendor.
      if (to === 'picked_up') moveVendorOrder(deps, d0.vendor_order_id, 'with_logistics', ctx.user!.id)
    })
    // Arriving: the customer gets their code by text.
    if (to === 'out_for_delivery') await sendCode(reload(d0.id), ctx.user!.id)
    return dto(reload(d0.id))
  })

  router.post('/api/logistics/deliveries/:id/complete', driverOnly, (ctx) => {
    const b = parse({
      code: str({ pattern: /^\d{6}$/, message: 'Enter the 6-digit code from the customer.' }),
      recipientName: str({ min: 2, max: 80, label: 'The name of the person who received it' }), note: optional(str({ max: 300 })), photo: optional(str({ max: 500 })),
    }, ctx.body)
    if (b.photo && !isOurImage(deps, b.photo)) throw unprocessable('photo', 'Please take the photo with the Karta app.')
    // A wrong guess must be COUNTED even though it is refused, so the refusal is raised after the transaction commits.
    const outcome = tx(db, () => {
      const d = mine(ctx.params.id as string, ctx.user!.id)
      if (d.status !== 'out_for_delivery') throw conflict('not_arrived', 'Mark the delivery as arrived before completing it.')
      if (d.code_wrong >= MAX_WRONG_CODES) throw conflict('code_locked', 'Too many wrong codes. Karta support will help you complete this delivery.')
      if (!d.code_hash || !d.code_salt) throw conflict('no_code', 'The customer’s code hasn’t been sent. Ask Karta support to resend it.')
      if (!safeEqual(sha256(`${d.code_salt}:${b.code}`), d.code_hash)) {
        run(db, 'UPDATE deliveries SET code_wrong = code_wrong + 1, updated_at = ? WHERE id = ?', now(), d.id)
        if (d.code_wrong + 1 >= MAX_WRONG_CODES) audit(deps, ctx, { action: 'delivery.code_locked', entityType: 'delivery', entityId: d.id })
        return 'wrong' as const
      }
      run(db, "UPDATE deliveries SET status = 'delivered', attempts = attempts + 1, proof_recipient = ?, proof_note = ?, proof_photo = ?, delivered_at = ?, code_hash = NULL, code_salt = NULL, updated_at = ? WHERE id = ?", b.recipientName, b.note ?? null, b.photo ?? null, now(), now(), d.id)
      event(d.id, 'delivered', ctx.user!.id)
      moveVendorOrder(deps, d.vendor_order_id, 'delivered', ctx.user!.id)
      audit(deps, ctx, { action: 'delivery.delivered', entityType: 'delivery', entityId: d.id })
      return dto(reload(d.id))
    })
    if (outcome === 'wrong') throw invalid({ code: 'That code doesn’t match. Ask the customer to check their text message.' })
    return outcome
  })

  router.post('/api/logistics/deliveries/:id/fail', driverOnly, (ctx) => {
    const b = parse({ reason: oneOf(FAILURE_REASONS), note: optional(str({ max: 300 })) }, ctx.body)
    if (b.reason === 'other' && (b.note ?? '').trim().length < 5) throw unprocessable('note', 'Please describe what happened.')
    return tx(db, () => {
      const d = mine(ctx.params.id as string, ctx.user!.id)
      if (!['in_transit', 'out_for_delivery'].includes(d.status)) throw conflict('cannot_fail', 'This delivery can’t be marked as failed right now.')
      run(db, "UPDATE deliveries SET status = 'failed', attempts = attempts + 1, failure_reason = ?, failure_note = ?, code_hash = NULL, code_salt = NULL, updated_at = ? WHERE id = ?", b.reason, b.note?.trim() || null, now(), d.id)
      event(d.id, 'failed', ctx.user!.id, b.note?.trim() || undefined)
      // Two failed attempts is a pattern worth a person's attention.
      if (d.attempts + 1 >= 2) audit(deps, ctx, { action: 'delivery.repeated_failure', entityType: 'delivery', entityId: d.id, meta: { attempts: d.attempts + 1 } })
      return dto(reload(d.id))
    })
  })
}
