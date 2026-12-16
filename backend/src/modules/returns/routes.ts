import type { Deps } from '../../deps.ts'
import { iso } from '../../platform/clock.ts'
import { newId } from '../../platform/crypto.ts'
import { all, get, run, tx } from '../../platform/db.ts'
import { conflict, forbidden, notFound, tooMany, unprocessable } from '../../platform/errors.ts'
import { requireRole, staffOnly, type Router } from '../../platform/http.ts'
import { array, int, object, oneOf, optional, parse, str } from '../../platform/validate.ts'
import { audit } from '../audit/audit.ts'
import { commissionKobo, POLICY } from '../marketplace/policy.ts'
import { issueRefund } from '../payments/refunds.ts'
import { isOurImage } from '../uploads/routes.ts'

const DAY = 86_400_000
const MAX_PHOTOS = 3
export const REASONS = ['damaged', 'defective', 'not_as_described', 'wrong_item', 'other'] as const
type Reason = (typeof REASONS)[number]
/** The vendor's (or the courier's) fault: needs photo evidence, and can earn back the delivery fee. */
const FAULT = new Set<Reason>(['damaged', 'defective', 'not_as_described', 'wrong_item'])
type Status = 'requested' | 'approved' | 'rejected' | 'escalated' | 'received' | 'refunded' | 'closed'

interface Row {
  id: string; number: string; order_id: string; vendor_id: string; customer_id: string; reason: Reason; details: string; photos: string; status: Status
  vendor_note: string | null; customer_note: string | null; admin_note: string | null; refund_claimed: number; refund_amount_kobo: number | null
  refund_status: 'pending' | 'completed' | null; refund_includes_delivery: number; refund_at: string | null; created_at: string; updated_at: string
}
type Viewer = 'customer' | 'vendor' | 'staff'

/**
 * Returns. A customer asks within the return window; the selling vendor approves or declines; a declined customer may
 * escalate to Karta; Karta confirms the item is back and refunds through Paystack. Each step checks WHO is acting and
 * what state the return is in. The vendor's reasons are for Karta only, and a customer's escalation is not shown to
 * the vendor, so the two never talk to each other through a return.
 */
export function returnRoutes(router: Router, deps: Deps) {
  const { db, clock, limiter } = deps
  const now = () => iso(clock.now())

  const event = (id: string, by: 'customer' | 'vendor' | 'admin' | 'system', action: string, note?: string) =>
    run(db, 'INSERT INTO return_events (id,return_id,at,by_role,action,note) VALUES (?,?,?,?,?,?)', newId(), id, now(), by, action, note?.trim() || null)
  const touch = (id: string) => run(db, 'UPDATE returns SET updated_at = ? WHERE id = ?', now(), id)
  const lines = (id: string) => all<{ listing_id: string; name: string; qty: number; unit_price_kobo: number }>(db, 'SELECT listing_id,name,qty,unit_price_kobo FROM return_lines WHERE return_id = ?', id)
  const businessName = (id: string) => get<{ business_name: string | null }>(db, 'SELECT business_name FROM users WHERE id = ?', id)?.business_name ?? 'Vendor'
  const labelOf = (name: string) => { const [f = 'Customer', ...rest] = name.trim().split(/\s+/); return rest.length ? `${f} ${rest[rest.length - 1]![0]!.toUpperCase()}.` : f }

  function dto(r: Row, viewer: Viewer) {
    const o = get<{ number: string; customer_id: string }>(db, 'SELECT number,customer_id FROM orders WHERE id = ?', r.order_id)!
    const c = get<{ name: string; email: string }>(db, 'SELECT name,email FROM users WHERE id = ?', r.customer_id)
    const vendorName = businessName(r.vendor_id)
    // Each side sees only its own notes: the vendor's reason is for Karta, the customer's escalation is for Karta.
    const events = all<{ at: string; by_role: string; action: string; note: string | null }>(db, 'SELECT at,by_role,action,note FROM return_events WHERE return_id = ? ORDER BY at, rowid', r.id)
      .map((e, i) => {
        const hide = (viewer === 'customer' && e.by_role === 'vendor') || (viewer === 'vendor' && e.by_role === 'customer' && e.action !== 'Return requested')
        return { id: `${r.id}-${i}`, at: e.at, by: e.by_role, action: e.action, note: hide ? undefined : e.note ?? undefined }
      })
    return {
      id: r.id, number: r.number, orderId: r.order_id, orderNumber: o.number, customerEmail: viewer === 'staff' ? c?.email : undefined, customerLabel: labelOf(c?.name ?? 'Customer'),
      lines: lines(r.id).map((l) => ({ productId: l.listing_id, name: l.name, qty: l.qty, unitPriceKobo: l.unit_price_kobo, vendorId: r.vendor_id, vendorName })),
      reason: r.reason, details: r.details, photos: JSON.parse(r.photos) as string[], status: r.status,
      vendorNote: viewer === 'customer' ? undefined : r.vendor_note ?? undefined,
      customerNote: viewer === 'vendor' ? undefined : r.customer_note ?? undefined,
      adminNote: r.admin_note ?? undefined,
      refund: r.refund_amount_kobo ? { amountKobo: r.refund_amount_kobo, status: r.refund_status, at: r.refund_at, includesDelivery: r.refund_includes_delivery === 1 } : undefined,
      events, createdAt: r.created_at, updatedAt: r.updated_at,
    }
  }
  const reload = (id: string) => get<Row>(db, 'SELECT * FROM returns WHERE id = ?', id) as Row

  /** How many of each item in this order can still be returned (closed returns give their quantity back). */
  const remaining = (orderId: string) => {
    const m = new Map<string, number>()
    for (const l of all<{ listing_id: string; qty: number }>(db, 'SELECT listing_id,qty FROM order_lines WHERE order_id = ?', orderId)) m.set(l.listing_id, (m.get(l.listing_id) ?? 0) + l.qty)
    for (const u of all<{ listing_id: string; q: number }>(db, "SELECT rl.listing_id, SUM(rl.qty) AS q FROM return_lines rl JOIN returns r ON r.id = rl.return_id WHERE r.order_id = ? AND r.status != 'closed' GROUP BY rl.listing_id", orderId)) m.set(u.listing_id, (m.get(u.listing_id) ?? 0) - u.q)
    return m
  }

  /* -------------------------------- customer --------------------------------- */
  router.post('/api/returns', requireRole('customer'), (ctx) => {
    const user = ctx.user!
    const b = parse({
      orderId: str({ min: 1, max: 64 }),
      items: array(object({ listingId: str({ min: 1, max: 64 }), qty: int({ min: 1, max: 20 }) }), { max: 20 }),
      reason: oneOf(REASONS), details: str({ max: 1500, label: 'The details' }), photos: optional(array(str({ min: 8, max: 500 }), { max: MAX_PHOTOS })),
    }, ctx.body)
    const photos = b.photos ?? []
    if (b.items.length === 0) throw unprocessable('items', 'Choose at least one item to return.')
    const details = b.details.trim()
    if (details.length < (b.reason === 'other' ? 20 : 10)) throw unprocessable('details', b.reason === 'other' ? 'Please explain what happened (at least 20 characters).' : 'Please describe the problem (at least 10 characters).')
    if (FAULT.has(b.reason) && photos.length === 0) throw unprocessable('photos', 'Add at least one clear photo showing the problem.')
    if (photos.some((u) => !isOurImage(deps, u))) throw unprocessable('photos', 'Please upload photos with the Karta uploader.')
    const wait = limiter.check(`return:${user.id}`, 10, 3_600_000)
    if (wait) throw tooMany(wait)

    return tx(db, () => {
      const order = get<{ id: string; customer_id: string }>(db, 'SELECT id,customer_id FROM orders WHERE id = ?', b.orderId)
      if (!order || order.customer_id !== user.id) throw notFound('Order not found.')

      const left = remaining(order.id)
      const picked: { listing_id: string; name: string; qty: number; unit: number; vendor_id: string }[] = []
      for (const it of b.items) {
        const line = get<{ name: string; unit_price_kobo: number; vendor_id: string }>(db, 'SELECT name,unit_price_kobo,vendor_id FROM order_lines WHERE order_id = ? AND listing_id = ?', order.id, it.listingId)
        if (!line) throw unprocessable('items', 'That item isn’t part of this order.')
        const have = left.get(it.listingId) ?? 0
        if (it.qty > have) throw unprocessable('items', `You can return at most ${have} of “${line.name}”.`)
        left.set(it.listingId, have - it.qty)
        picked.push({ listing_id: it.listingId, name: line.name, qty: it.qty, unit: line.unit_price_kobo, vendor_id: line.vendor_id })
      }
      // One request deals with one vendor, so one person decides it.
      const vendors = new Set(picked.map((p) => p.vendor_id))
      if (vendors.size > 1) throw unprocessable('items', 'Please return items from different vendors in separate requests.')
      const vendorId = [...vendors][0]!

      const vo = get<{ status: string; delivered_at: string | null }>(db, 'SELECT status,delivered_at FROM vendor_orders WHERE order_id = ? AND vendor_id = ?', order.id, vendorId)
      if (!vo || vo.status !== 'delivered' || !vo.delivered_at) throw forbidden('You can return items once they have been delivered.', 'not_delivered')
      if (Date.parse(vo.delivered_at) + POLICY.returnWindowDays * DAY < clock.now()) throw forbidden('The return window for these items has closed.', 'window_closed')

      const id = newId()
      const number = `RET-${1001 + get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM returns')!.n}`
      run(db, `INSERT INTO returns (id,number,order_id,vendor_id,customer_id,reason,details,photos,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'requested',?,?)`,
        id, number, order.id, vendorId, user.id, b.reason, details, JSON.stringify(photos), now(), now())
      for (const p of picked) run(db, 'INSERT INTO return_lines (id,return_id,listing_id,name,qty,unit_price_kobo) VALUES (?,?,?,?,?,?)', newId(), id, p.listing_id, p.name, p.qty, p.unit)
      event(id, 'customer', 'Return requested', details)
      audit(deps, ctx, { action: 'return.requested', entityType: 'return', entityId: id })
      ctx.json(201, dto(reload(id), 'customer'))
    })
  })

  const own = (id: string, userId: string) => {
    const r = get<Row>(db, 'SELECT * FROM returns WHERE id = ?', id)
    // Someone else's return looks exactly like a missing one.
    if (!r || r.customer_id !== userId) throw notFound('Return not found.')
    return r
  }
  router.get('/api/returns', requireRole('customer'), (ctx) => ({ returns: all<Row>(db, 'SELECT * FROM returns WHERE customer_id = ? ORDER BY created_at DESC LIMIT 200', ctx.user!.id).map((r) => dto(r, 'customer')) }))
  router.get('/api/returns/:id', requireRole('customer'), (ctx) => dto(own(ctx.params.id as string, ctx.user!.id), 'customer'))

  router.post('/api/returns/:id/cancel', requireRole('customer'), (ctx) => tx(db, () => {
    const r = own(ctx.params.id as string, ctx.user!.id)
    if (r.status !== 'requested') throw conflict('cannot_cancel', 'This return can no longer be cancelled.')
    run(db, "UPDATE returns SET status = 'closed' WHERE id = ?", r.id); touch(r.id); event(r.id, 'customer', 'Cancelled by customer')
    return dto(reload(r.id), 'customer')
  }))

  router.post('/api/returns/:id/escalate', requireRole('customer'), (ctx) => {
    const { note } = parse({ note: str({ min: 10, max: 500, label: 'Your reason' }) }, ctx.body)
    return tx(db, () => {
      const r = own(ctx.params.id as string, ctx.user!.id)
      if (r.status !== 'rejected') throw conflict('cannot_escalate', 'Only a declined return can be escalated.')
      run(db, "UPDATE returns SET status = 'escalated', customer_note = ? WHERE id = ?", note.trim(), r.id); touch(r.id); event(r.id, 'customer', 'Escalated to Karta', note)
      return dto(reload(r.id), 'customer')
    })
  })

  /* --------------------------------- vendor ---------------------------------- */
  router.get('/api/vendor/returns', requireRole('vendor'), (ctx) =>
    ({ returns: all<Row>(db, 'SELECT * FROM returns WHERE vendor_id = ? ORDER BY created_at DESC LIMIT 200', ctx.user!.id).map((r) => dto(r, 'vendor')) }))

  router.post('/api/vendor/returns/:id/decide', requireRole('vendor'), (ctx) => {
    const b = parse({ decision: oneOf(['approve', 'reject'] as const), note: optional(str({ max: 500 })) }, ctx.body)
    const note = (b.note ?? '').trim()
    if (b.decision === 'reject' && note.length < 10) throw unprocessable('note', 'Explain your decision (at least 10 characters). Only Karta sees it.')
    return tx(db, () => {
      const r = get<Row>(db, 'SELECT * FROM returns WHERE id = ?', ctx.params.id as string)
      if (!r || r.vendor_id !== ctx.user!.id) throw notFound('Return not found.')
      if (r.status !== 'requested') throw conflict('already_answered', 'This return has already been answered.')
      run(db, 'UPDATE returns SET status = ?, vendor_note = ? WHERE id = ?', b.decision === 'approve' ? 'approved' : 'rejected', note || null, r.id); touch(r.id)
      event(r.id, 'vendor', b.decision === 'approve' ? 'Approved by vendor' : 'Declined by vendor', note)
      return dto(reload(r.id), 'vendor')
    })
  })

  /* ---------------------------------- staff ---------------------------------- */
  router.get('/api/admin/returns', staffOnly, () => ({ returns: all<Row>(db, 'SELECT * FROM returns ORDER BY created_at DESC LIMIT 300').map((r) => dto(r, 'staff')) }))

  router.post('/api/admin/returns/:id/decide', staffOnly, (ctx) => {
    const b = parse({ decision: oneOf(['uphold', 'dismiss'] as const), note: str({ min: 10, max: 500, label: 'The reason' }) }, ctx.body)
    return tx(db, () => {
      const r = get<Row>(db, 'SELECT * FROM returns WHERE id = ?', ctx.params.id as string)
      if (!r) throw notFound('Return not found.')
      if (r.status !== 'escalated') throw conflict('not_escalated', 'This return isn’t waiting for a Karta decision.')
      run(db, 'UPDATE returns SET status = ?, admin_note = ? WHERE id = ?', b.decision === 'uphold' ? 'approved' : 'closed', b.note.trim(), r.id); touch(r.id)
      event(r.id, 'admin', b.decision === 'uphold' ? 'Approved by Karta' : 'Dismissed by Karta', b.note)
      audit(deps, ctx, { action: `return.${b.decision === 'uphold' ? 'upheld' : 'dismissed'}`, entityType: 'return', entityId: r.id })
      return dto(reload(r.id), 'staff')
    })
  })

  router.post('/api/admin/returns/:id/received', staffOnly, (ctx) => tx(db, () => {
    const r = get<Row>(db, 'SELECT * FROM returns WHERE id = ?', ctx.params.id as string)
    if (!r) throw notFound('Return not found.')
    if (r.status !== 'approved') throw conflict('not_approved', 'Only an approved return can be marked as received.')
    run(db, "UPDATE returns SET status = 'received' WHERE id = ?", r.id); touch(r.id); event(r.id, 'admin', 'Item received and checked')
    return dto(reload(r.id), 'staff')
  }))

  /**
   * Refund = the price of the returned items. When the fault is the vendor's AND the whole order ends up returned, the
   * delivery fee goes back too, once. (CONFIRM this policy with the business. Assembly fees are not refunded here.)
   */
  router.post('/api/admin/returns/:id/refund', staffOnly, async (ctx) => {
    // Claim the refund BEFORE calling Paystack, so a double click can never pay twice.
    const claim = tx(db, () => {
      const r = get<Row>(db, 'SELECT * FROM returns WHERE id = ?', ctx.params.id as string)
      if (!r) throw notFound('Return not found.')
      if (r.status !== 'received') throw conflict('not_received', 'Refunds are issued after the item is received.')
      const taken = run(db, 'UPDATE returns SET refund_claimed = 1 WHERE id = ? AND refund_claimed = 0', r.id)
      if (taken.changes === 0) throw conflict('refund_in_progress', 'This refund is already being processed.')

      const order = get<{ delivery_kobo: number; delivery_refunded: number; total_kobo: number; refunded_kobo: number }>(db, 'SELECT delivery_kobo,delivery_refunded,total_kobo,refunded_kobo FROM orders WHERE id = ?', r.order_id)!
      const items = lines(r.id).reduce((s, l) => s + l.unit_price_kobo * l.qty, 0)

      // What counts as returned so far: this request, plus earlier ones already refunded.
      const back = new Map<string, number>()
      for (const l of all<{ listing_id: string; q: number }>(db, "SELECT rl.listing_id, SUM(rl.qty) AS q FROM return_lines rl JOIN returns x ON x.id = rl.return_id WHERE x.order_id = ? AND (x.id = ? OR x.status = 'refunded') GROUP BY rl.listing_id", r.order_id, r.id)) back.set(l.listing_id, l.q)
      const whole = all<{ listing_id: string; q: number }>(db, 'SELECT listing_id, SUM(qty) AS q FROM order_lines WHERE order_id = ? GROUP BY listing_id', r.order_id).every((l) => (back.get(l.listing_id) ?? 0) >= l.q)
      const includesDelivery = FAULT.has(r.reason) && whole && order.delivery_refunded === 0
      const amount = items + (includesDelivery ? order.delivery_kobo : 0)

      const payment = get<{ reference: string }>(db, "SELECT reference FROM payments WHERE order_id = ? AND status = 'paid' ORDER BY paid_at LIMIT 1", r.order_id)
      if (!payment) { run(db, 'UPDATE returns SET refund_claimed = 0 WHERE id = ?', r.id); throw conflict('no_payment', 'No payment is recorded for this order.') }
      if (amount + order.refunded_kobo > order.total_kobo) { run(db, 'UPDATE returns SET refund_claimed = 0 WHERE id = ?', r.id); throw unprocessable('amount', 'This refund would be more than the customer paid.') }
      return { r, amount, items, includesDelivery, reference: payment.reference }
    })

    let outcome: { status: 'pending' | 'completed' }
    try {
      outcome = await issueRefund(deps, { reference: claim.reference, amountKobo: claim.amount, note: `Return ${claim.r.number}`, by: { id: ctx.user!.id, role: ctx.user!.role } })
    } catch (e) {
      run(db, 'UPDATE returns SET refund_claimed = 0 WHERE id = ?', claim.r.id) // let staff try again
      throw e
    }

    return tx(db, () => {
      run(db, `UPDATE returns SET status = 'refunded', refund_amount_kobo = ?, refund_status = ?, refund_includes_delivery = ?, refund_at = ? WHERE id = ?`, claim.amount, outcome.status, claim.includesDelivery ? 1 : 0, now(), claim.r.id); touch(claim.r.id)
      run(db, 'UPDATE orders SET return_refunded_kobo = return_refunded_kobo + ?, delivery_refunded = CASE WHEN ? = 1 THEN 1 ELSE delivery_refunded END WHERE id = ?', claim.amount, claim.includesDelivery ? 1 : 0, claim.r.order_id)

      // The vendor no longer keeps the money for items that came back, unless it was already paid out.
      const vo = get<{ id: string; subtotal_kobo: number; payout_id: string | null }>(db, 'SELECT id,subtotal_kobo,payout_id FROM vendor_orders WHERE order_id = ? AND vendor_id = ?', claim.r.order_id, claim.r.vendor_id)
      if (vo) {
        if (vo.payout_id) {
          audit(deps, ctx, { action: 'return.refund_after_payout', entityType: 'vendor_order', entityId: vo.id, meta: { itemsKobo: claim.items, returnNumber: claim.r.number } })
        } else {
          const subtotal = Math.max(0, vo.subtotal_kobo - claim.items)
          const fee = commissionKobo(subtotal)
          run(db, 'UPDATE vendor_orders SET subtotal_kobo = ?, commission_kobo = ?, net_kobo = ?, updated_at = ? WHERE id = ?', subtotal, fee, subtotal - fee, now(), vo.id)
        }
      }
      event(claim.r.id, 'admin', 'Refund issued', `${outcome.status === 'pending' ? 'Pending' : 'Completed'}: ${(claim.amount / 100).toLocaleString('en-NG')} naira`)
      audit(deps, ctx, { action: 'return.refunded', entityType: 'return', entityId: claim.r.id, meta: { amountKobo: claim.amount } })
      return dto(reload(claim.r.id), 'staff')
    })
  })
}
