import type { Deps } from '../../deps.ts'
import { iso } from '../../platform/clock.ts'
import { newId } from '../../platform/crypto.ts'
import { all, get, run, tx } from '../../platform/db.ts'
import { conflict, notFound, tooMany, unprocessable } from '../../platform/errors.ts'
import { requireRole, staffOnly, type Router } from '../../platform/http.ts'
import { array, bool, int, normalisePhone, object, oneOf, parse, phoneNg, str } from '../../platform/validate.ts'
import { audit } from '../audit/audit.ts'

const VEHICLES = ['motorbike', 'car', 'van', 'truck'] as const
const DOC_KINDS = ['government_id', 'drivers_licence', 'vehicle_papers'] as const

interface Row {
  id: string; user_id: string; status: 'under_review' | 'approved' | 'rejected'; name: string; phone: string; state: string; city: string
  vehicle: (typeof VEHICLES)[number]; plate_number: string; licence_number: string; experience_years: number; guarantor_name: string; guarantor_phone: string
  documents: string; note: string | null; decided_by: string | null; decided_at: string | null; submitted_at: string; updated_at: string
}

/**
 * Driver applications. Anyone signed in as a CUSTOMER can apply; only Karta staff can approve. Approval upgrades that account to a
 * driver, and requires a VERIFIED phone number (drivers phone customers). Everything the
 * applicant typed is validated here, not just in the browser.
 */
export function driverApplicationRoutes(router: Router, deps: Deps) {
  const { db, clock, limiter } = deps
  const now = () => iso(clock.now())

  const log = (applicationId: string, by: string, action: 'submitted' | 'approved' | 'rejected', note?: string) =>
    run(db, 'INSERT INTO driver_application_log (id,application_id,at,by_email,action,note) VALUES (?,?,?,?,?,?)', newId(), applicationId, now(), by, action, note ?? null)

  const dto = (r: Row, staff: boolean) => {
    const u = get<{ email: string; phone_verified_at: string | null }>(db, 'SELECT email, phone_verified_at FROM users WHERE id = ?', r.user_id)
    return {
      id: r.id, email: u?.email, name: r.name, phone: r.phone, state: r.state, city: r.city, vehicle: r.vehicle, plateNumber: r.plate_number, licenceNumber: r.licence_number,
      experienceYears: r.experience_years, guarantor: { name: r.guarantor_name, phone: r.guarantor_phone }, documents: JSON.parse(r.documents) as unknown[],
      status: r.status, note: r.note ?? undefined, submittedAt: r.submitted_at, decidedAt: r.decided_at ?? undefined,
      ...(staff ? { decidedBy: r.decided_by ?? undefined, phoneVerified: !!u?.phone_verified_at, log: all<{ id: string; at: string; by_email: string; action: string; note: string | null }>(db, 'SELECT id,at,by_email,action,note FROM driver_application_log WHERE application_id = ? ORDER BY at, rowid', r.id).map((l) => ({ id: l.id, at: l.at, by: l.by_email, action: l.action, note: l.note ?? undefined })) } : {}),
    }
  }

  /* -------------------------------- applicant -------------------------------- */
  router.post('/api/driver-applications', requireRole('customer'), (ctx) => {
    const user = ctx.user!
    const b = parse({
      name: str({ min: 2, max: 80, label: 'Your name' }), phone: phoneNg(), state: str({ min: 2, max: 40 }), city: str({ min: 2, max: 80 }),
      vehicle: oneOf(VEHICLES), plateNumber: str({ pattern: /^[A-Za-z0-9][A-Za-z0-9\s-]{4,11}$/, message: 'Enter the plate number, for example ABC-123DE.' }),
      licenceNumber: str({ pattern: /^[A-Za-z0-9-]{6,20}$/, message: 'Enter your driver’s licence number (6 to 20 letters and digits).' }),
      experienceYears: int({ min: 0, max: 60 }),
      guarantorName: str({ min: 2, max: 80, label: 'Your guarantor’s name' }), guarantorPhone: phoneNg(),
      documents: array(object({ kind: oneOf(DOC_KINDS), fileName: str({ min: 3, max: 120, pattern: /\.(jpe?g|png|pdf)$/i, message: 'Documents must be a JPG, PNG or PDF.' }), sizeKb: int({ min: 1, max: 5120 }) }), { max: 6 }),
      agreed: bool(),
    }, ctx.body)

    const fields: Record<string, string> = {}
    if (!b.agreed) fields.agreed = 'Please accept the driver terms to apply.'
    for (const k of DOC_KINDS) if (!b.documents.some((d) => d.kind === k)) fields[k] = 'This document is required.'
    if (normalisePhone(b.guarantorPhone) === normalisePhone(b.phone)) fields.guarantorPhone = 'Your guarantor needs a different phone number from yours.'
    if (Object.keys(fields).length) throw unprocessable(Object.keys(fields)[0]!, Object.values(fields)[0]!)

    const wait = limiter.check(`driver-apply:${user.id}`, 5, 3_600_000)
    if (wait) throw tooMany(wait)

    return tx(db, () => {
      const existing = get<Row>(db, 'SELECT * FROM driver_applications WHERE user_id = ?', user.id)
      if (existing && existing.status !== 'rejected') throw conflict('already_applied', existing.status === 'approved' ? 'You’re already approved.' : 'Your application is already under review.')
      const docs = JSON.stringify(b.documents)
      const values = [b.name, b.phone.trim(), b.state, b.city.trim(), b.vehicle, b.plateNumber.trim().toUpperCase(), b.licenceNumber.trim().toUpperCase(), b.experienceYears, b.guarantorName, b.guarantorPhone.trim(), docs, now(), now()] as const
      let id: string
      if (existing) {
        // Re-applying after a rejection reuses the same file, with a fresh review.
        id = existing.id
        run(db, `UPDATE driver_applications SET status='under_review', name=?, phone=?, state=?, city=?, vehicle=?, plate_number=?, licence_number=?, experience_years=?, guarantor_name=?, guarantor_phone=?, documents=?, note=NULL, decided_by=NULL, decided_at=NULL, submitted_at=?, updated_at=? WHERE id=?`, ...values, id)
      } else {
        id = newId()
        run(db, `INSERT INTO driver_applications (id,user_id,status,name,phone,state,city,vehicle,plate_number,licence_number,experience_years,guarantor_name,guarantor_phone,documents,submitted_at,updated_at) VALUES (?,?,'under_review',?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, user.id, ...values)
      }
      log(id, user.email, 'submitted')
      audit(deps, ctx, { action: 'driver_application.submitted', entityType: 'driver_application', entityId: id })
      ctx.json(201, dto(get<Row>(db, 'SELECT * FROM driver_applications WHERE id = ?', id) as Row, false))
    })
  })

  router.get('/api/driver-applications/mine', requireRole('customer', 'logistics'), (ctx) => {
    const r = get<Row>(db, 'SELECT * FROM driver_applications WHERE user_id = ?', ctx.user!.id)
    return { application: r ? dto(r, false) : null }
  })

  /* ---------------------------------- staff ---------------------------------- */
  router.get('/api/admin/driver-applications', staffOnly, () =>
    ({ applications: all<Row>(db, 'SELECT * FROM driver_applications ORDER BY submitted_at DESC LIMIT 300').map((r) => dto(r, true)) }))

  router.post('/api/admin/driver-applications/:id/decision', staffOnly, (ctx) => {
    const b = parse({ decision: oneOf(['approve', 'reject'] as const), note: str({ max: 500 }) }, { ...(ctx.body as object), note: (ctx.body as { note?: string })?.note ?? '' })
    const note = b.note.trim()
    if (b.decision === 'reject' && note.length < 10) throw unprocessable('note', 'Tell the applicant why (at least 10 characters).')
    return tx(db, () => {
      const r = get<Row>(db, 'SELECT * FROM driver_applications WHERE id = ?', ctx.params.id as string)
      if (!r) throw notFound('Application not found.')
      if (r.status !== 'under_review') throw conflict('already_decided', 'This application has already been decided.')

      if (b.decision === 'approve') {
        const u = get<{ role: string; phone_verified_at: string | null; disabled_at: string | null }>(db, 'SELECT role, phone_verified_at, disabled_at FROM users WHERE id = ? AND deleted_at IS NULL', r.user_id)
        if (!u || u.disabled_at) throw conflict('account_unavailable', 'This applicant’s account is no longer available.')
        if (u.role !== 'customer') throw conflict('not_a_customer', 'Only a customer account can be upgraded to a driver.')
        // Drivers phone customers, so their number must be verified first.
        if (!u.phone_verified_at) throw unprocessable('phone', 'The applicant hasn’t verified their phone number yet.')
        run(db, "UPDATE users SET role = 'logistics' WHERE id = ?", r.user_id)
      }
      run(db, 'UPDATE driver_applications SET status = ?, note = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?', b.decision === 'approve' ? 'approved' : 'rejected', b.decision === 'reject' ? note : null, ctx.user!.email, now(), now(), r.id)
      log(r.id, ctx.user!.email, b.decision === 'approve' ? 'approved' : 'rejected', note || undefined)
      audit(deps, ctx, { action: `driver_application.${b.decision === 'approve' ? 'approved' : 'rejected'}`, entityType: 'driver_application', entityId: r.id })
      return dto(get<Row>(db, 'SELECT * FROM driver_applications WHERE id = ?', r.id) as Row, true)
    })
  })
}
