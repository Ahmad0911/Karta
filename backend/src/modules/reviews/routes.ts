import type { Deps } from '../../deps.ts'
import { iso } from '../../platform/clock.ts'
import { newId } from '../../platform/crypto.ts'
import { all, get, run, tx } from '../../platform/db.ts'
import { conflict, forbidden, notFound, tooMany, unprocessable } from '../../platform/errors.ts'
import { requireRole, staffOnly, type Router } from '../../platform/http.ts'
import { int, oneOf, parse, str } from '../../platform/validate.ts'
import { audit } from '../audit/audit.ts'
import { CONTACT_MESSAGE, containsContactInfo } from '../requests/rules.ts'

export const LOGISTICS_ID = 'karta-logistics'
const LIMITS = { minBody: 10, maxBody: 1000 } as const

interface Row {
  id: string; target: 'vendor' | 'logistics'; target_id: string; target_name: string; order_id: string; author_id: string; author_label: string
  rating: number; body: string; status: 'published' | 'hidden'; hidden_reason: string | null; reply_body: string | null; reply_at: string | null; created_at: string
}

/** "Chidinma Okafor" → "Chidinma O." */
const labelOf = (name: string) => {
  const [first = 'Customer', ...rest] = name.trim().split(/\s+/)
  return rest.length ? `${first} ${rest[rest.length - 1]![0]!.toUpperCase()}.` : first
}

/**
 * Reviews. Only the customer of a DELIVERED order can review, once per order and thing reviewed. Nobody can edit
 * one. Only Karta staff reply (once) or hide a review, and hiding records why.
 */
export function reviewRoutes(router: Router, deps: Deps) {
  const { db, clock, limiter } = deps
  const now = () => iso(clock.now())

  /** What anyone may see: no email, no order, no author id. */
  const publicDto = (r: Row) => ({
    id: r.id, target: r.target, targetId: r.target_id, targetName: r.target_name, authorLabel: r.author_label, rating: r.rating, body: r.body,
    createdAt: r.created_at, reply: r.reply_body ? { body: r.reply_body, at: r.reply_at } : undefined,
  })
  const staffDto = (r: Row) => ({
    ...publicDto(r), status: r.status, hiddenReason: r.hidden_reason ?? undefined, orderId: r.order_id,
    authorEmail: get<{ email: string }>(db, 'SELECT email FROM users WHERE id = ?', r.author_id)?.email,
  })

  router.post('/api/reviews', requireRole('customer'), (ctx) => {
    const user = ctx.user!
    const b = parse({
      orderId: str({ min: 1, max: 64 }), target: oneOf(['vendor', 'logistics'] as const), targetId: str({ min: 1, max: 64 }),
      rating: int({ min: 1, max: 5 }), body: str({ min: LIMITS.minBody, max: LIMITS.maxBody, label: 'Your review' }),
    }, ctx.body)
    if (containsContactInfo(b.body)) throw unprocessable('body', CONTACT_MESSAGE)
    const wait = limiter.check(`review:${user.id}`, 10, 3_600_000)
    if (wait) throw tooMany(wait)

    return tx(db, () => {
      const order = get<{ id: string; customer_id: string }>(db, 'SELECT id,customer_id FROM orders WHERE id = ?', b.orderId)
      // Someone else's order looks exactly like a missing one.
      if (!order || order.customer_id !== user.id) throw notFound('Order not found.')

      let targetName: string
      if (b.target === 'vendor') {
        const vo = get<{ status: string }>(db, 'SELECT status FROM vendor_orders WHERE order_id = ? AND vendor_id = ?', order.id, b.targetId)
        if (!vo) throw unprocessable('targetId', 'That vendor wasn’t part of this order.')
        if (vo.status !== 'delivered') throw forbidden('You can review once this part of your order has been delivered.', 'not_delivered')
        targetName = get<{ business_name: string | null }>(db, 'SELECT business_name FROM users WHERE id = ?', b.targetId)?.business_name ?? 'Vendor'
      } else {
        if (b.targetId !== LOGISTICS_ID) throw unprocessable('targetId', 'That delivery partner wasn’t part of this order.')
        if (!get(db, "SELECT 1 AS x FROM vendor_orders WHERE order_id = ? AND status = 'delivered'", order.id)) throw forbidden('You can rate the delivery once your order has arrived.', 'not_delivered')
        targetName = 'Karta Delivery'
      }

      if (get(db, 'SELECT 1 AS x FROM reviews WHERE order_id = ? AND target = ? AND target_id = ? AND author_id = ?', order.id, b.target, b.targetId, user.id)) throw conflict('already_reviewed', 'You’ve already reviewed this order.')

      const id = newId()
      run(db, `INSERT INTO reviews (id,target,target_id,target_name,order_id,author_id,author_label,rating,body,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,'published',?)`,
        id, b.target, b.targetId, targetName, order.id, user.id, labelOf(user.name), b.rating, b.body.trim(), now())
      audit(deps, ctx, { action: 'review.created', entityType: 'review', entityId: id })
      ctx.json(201, publicDto(get<Row>(db, 'SELECT * FROM reviews WHERE id = ?', id) as Row))
    })
  })

  /** Public: everything published. Ratings on the shop and vendor pages are built from this. */
  router.get('/api/reviews', () =>
    ({ reviews: all<Row>(db, "SELECT * FROM reviews WHERE status = 'published' ORDER BY created_at DESC LIMIT 3000").map(publicDto) }))

  /** The signed-in customer's own, so "you've already reviewed this" survives a refresh. */
  router.get('/api/reviews/mine', requireRole('customer'), (ctx) =>
    ({ reviews: all<Row>(db, 'SELECT * FROM reviews WHERE author_id = ? ORDER BY created_at DESC LIMIT 500', ctx.user!.id).map((r) => ({ ...publicDto(r), orderId: r.order_id })) }))

  /* ---------------------------------- staff ---------------------------------- */
  router.get('/api/admin/reviews', staffOnly, () => ({ reviews: all<Row>(db, 'SELECT * FROM reviews ORDER BY created_at DESC LIMIT 1000').map(staffDto) }))

  router.post('/api/admin/reviews/:id/hide', staffOnly, (ctx) => {
    const { reason } = parse({ reason: str({ min: 5, max: 300, label: 'The reason' }) }, ctx.body)
    return tx(db, () => {
      const r = get<Row>(db, 'SELECT * FROM reviews WHERE id = ?', ctx.params.id as string)
      if (!r) throw notFound('Review not found.')
      run(db, "UPDATE reviews SET status = 'hidden', hidden_reason = ? WHERE id = ?", reason, r.id)
      audit(deps, ctx, { action: 'review.hidden', entityType: 'review', entityId: r.id, meta: { reason } })
      return staffDto(get<Row>(db, 'SELECT * FROM reviews WHERE id = ?', r.id) as Row)
    })
  })

  router.post('/api/admin/reviews/:id/unhide', staffOnly, (ctx) => tx(db, () => {
    const r = get<Row>(db, 'SELECT * FROM reviews WHERE id = ?', ctx.params.id as string)
    if (!r) throw notFound('Review not found.')
    run(db, "UPDATE reviews SET status = 'published', hidden_reason = NULL WHERE id = ?", r.id)
    audit(deps, ctx, { action: 'review.restored', entityType: 'review', entityId: r.id })
    return staffDto(get<Row>(db, 'SELECT * FROM reviews WHERE id = ?', r.id) as Row)
  }))

  /** Vendors never reply to customers: Karta does, once. */
  router.post('/api/admin/reviews/:id/reply', staffOnly, (ctx) => {
    const { body } = parse({ body: str({ min: 5, max: 600, label: 'The reply' }) }, ctx.body)
    return tx(db, () => {
      const r = get<Row>(db, 'SELECT * FROM reviews WHERE id = ?', ctx.params.id as string)
      if (!r) throw notFound('Review not found.')
      if (r.reply_body) throw conflict('already_replied', 'This review already has a reply.')
      run(db, 'UPDATE reviews SET reply_body = ?, reply_at = ? WHERE id = ?', body, now(), r.id)
      audit(deps, ctx, { action: 'review.replied', entityType: 'review', entityId: r.id })
      return staffDto(get<Row>(db, 'SELECT * FROM reviews WHERE id = ?', r.id) as Row)
    })
  })
}
