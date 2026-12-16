import type { Deps } from '../../deps.ts'
import { iso } from '../../platform/clock.ts'
import { newId } from '../../platform/crypto.ts'
import { get, run, tx } from '../../platform/db.ts'
import { AppError, conflict, notFound, unprocessable } from '../../platform/errors.ts'
import { PaystackError } from '../../platform/paystack.ts'
import { audit } from '../audit/audit.ts'
import type { PaymentRow } from './service.ts'

/**
 * The ONE place money goes back to a customer. Never more than was paid, recorded before Paystack is called, and
 * marked failed if Paystack refuses. Used by the staff refund screen and by returns.
 */
export async function issueRefund(deps: Deps, i: { reference: string; amountKobo: number; note: string; by: { id: string; role: string } }): Promise<{ status: 'pending' | 'completed'; reference: string }> {
  if (!deps.paystack) throw new AppError(503, 'payments_unavailable', 'Online payment isn’t available yet. Please try again later.')
  const { db, clock } = deps

  const id = tx(db, () => {
    const p = get<PaymentRow>(db, 'SELECT * FROM payments WHERE reference = ?', i.reference)
    if (!p) throw notFound('Payment not found.')
    if (p.status !== 'paid') throw conflict('not_paid', 'Only paid payments can be refunded.')
    const used = get<{ s: number | null }>(db, "SELECT SUM(amount_kobo) AS s FROM refunds WHERE reference = ? AND status IN ('pending','completed')", i.reference)?.s ?? 0
    if (used + i.amountKobo > (p.paid_amount_kobo ?? 0)) throw unprocessable('amountKobo', 'That is more than was paid.')
    const rid = newId()
    run(db, "INSERT INTO refunds (id,reference,amount_kobo,status,note,created_by,created_at) VALUES (?,?,?,'pending',?,?,?)", rid, i.reference, i.amountKobo, i.note, i.by.id, iso(clock.now()))
    audit(deps, null, { actor: i.by, action: 'refund.requested', entityType: 'payment', entityId: i.reference, meta: { amountKobo: i.amountKobo } })
    return rid
  })

  try {
    const r = await deps.paystack.refund({ reference: i.reference, amountKobo: i.amountKobo, note: i.note })
    if (r.status === 'failed') {
      run(db, "UPDATE refunds SET status = 'failed' WHERE id = ?", id)
      throw new AppError(502, 'payment_provider_error', 'The payment provider could not process the refund.')
    }
    if (r.status === 'completed') {
      tx(db, () => {
        run(db, "UPDATE refunds SET status = 'completed' WHERE id = ?", id)
        run(db, 'UPDATE orders SET refunded_kobo = refunded_kobo + ? WHERE id = (SELECT order_id FROM payments WHERE reference = ?)', i.amountKobo, i.reference)
      })
    }
    return { status: r.status, reference: i.reference }
  } catch (e) {
    if (!(e instanceof AppError)) run(db, "UPDATE refunds SET status = 'failed' WHERE id = ?", id)
    if (e instanceof PaystackError) throw new AppError(502, 'payment_provider_error', 'We couldn’t reach the payment service. Please try again.')
    throw e
  }
}
