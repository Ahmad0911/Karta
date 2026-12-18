// Run with KARTA_API=http://api.test/api and KARTA_DEV=0
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

const log = []; const bodies = []
const docs = [{ kind: 'government_id', fileName: 'nin.jpg', sizeKb: 220 }, { kind: 'drivers_licence', fileName: 'licence.pdf', sizeKb: 300 }, { kind: 'vehicle_papers', fileName: 'papers.png', sizeKb: 180 }]
let app = null
let failNext = null
const json = (s, b) => new Response(b === undefined ? null : JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
const make = (b) => ({ id: 'a1', email: 'musa@mail.com', name: b.name, phone: b.phone, state: b.state, city: b.city, vehicle: b.vehicle, plateNumber: b.plateNumber.toUpperCase(), licenceNumber: b.licenceNumber.toUpperCase(), experienceYears: b.experienceYears, guarantor: { name: b.guarantorName, phone: b.guarantorPhone }, documents: b.documents, status: 'under_review', submittedAt: '2026-12-01T10:00:00.000Z', phoneVerified: true, log: [{ id: 'l1', at: '2026-12-01T10:00:00.000Z', by: 'musa@mail.com', action: 'submitted' }] })
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace('http://api.test/api', ''); const method = init.method ?? 'GET'; const body = init.body ? JSON.parse(init.body) : undefined
  log.push(`${method} ${path}`); if (body) bodies.push(body)
  if (failNext) { const f = failNext; failNext = null; return f }
  if (method === 'POST' && path === '/driver-applications') { app = make(body); return json(201, app) }
  if (method === 'GET' && path === '/driver-applications/mine') return json(200, { application: app })
  if (method === 'GET' && path === '/admin/driver-applications') return json(200, { applications: app ? [app] : [] })
  if (method === 'POST' && path === '/admin/driver-applications/a1/decision') { app.status = body.decision === 'approve' ? 'approved' : 'rejected'; app.note = body.note || undefined; app.log.push({ id: 'l2', at: 't', by: 'admin@karta.test', action: app.status === 'approved' ? 'approved' : 'rejected', note: body.note }); return json(200, app) }
  return json(404, { error: { code: 'not_found', message: 'nope' } })
}

const { useAuthStore } = await import('@/store/auth.store')
const { useApplicationsStore } = await import('@/modules/logistics/applications.store')
const A = () => useApplicationsStore.getState()
const as = u => useAuthStore.setState({ user: u, isAuthenticated: !!u })
const me = { id: 'u1', name: 'Musa Danladi', email: 'musa@mail.com', role: 'customer' }
const input = { name: 'Musa Danladi', phone: '08031112222', state: 'FCT (Abuja)', city: 'Abuja', vehicle: 'van', plateNumber: 'abc-123de', licenceNumber: 'lag12345678', experienceYears: '6', guarantorName: 'Hajiya Zainab', guarantorPhone: '08055556666', documents: docs, agreed: true }

console.log('\nThe applicant')
as(me)
await A().syncApplications()
ok('someone who has not applied sees nothing', A().loaded && Object.keys(A().byEmail).length === 0)
const bad = await A().submit('musa@mail.com', { ...input, plateNumber: '!!' })
ok('a bad plate is refused before reaching the server, with the field named', !bad.ok && !!bad.fields?.plateNumber && !log.includes('POST /driver-applications'))
ok('someone else’s email cannot be used', !(await A().submit('other@mail.com', input)).ok)
const sent = await A().submit('musa@mail.com', input)
ok('a good application goes to the server with a numeric experience', sent.ok && bodies.at(-1).experienceYears === 6 && bodies.at(-1).agreed === true && bodies.at(-1).guarantorPhone === '08055556666')
ok('the screen then shows the server’s record', A().byEmail['musa@mail.com'].status === 'under_review' && A().byEmail['musa@mail.com'].plateNumber === 'ABC-123DE' && A().byEmail['musa@mail.com'].id === 'a1')
failNext = json(409, { error: { code: 'already_applied', message: 'Your application is already under review.' } })
const dup = await A().submit('musa@mail.com', input)
ok('the server’s refusal is shown in plain words', !dup.ok && /already under review/.test(dup.error))

console.log('\nKarta staff')
as({ id: 'a0', name: 'Admin', email: 'admin@karta.test', role: 'admin' })
await A().syncApplications()
ok('staff see every application, with whether the phone is verified', A().byEmail['musa@mail.com'].phoneVerified === true && A().byEmail['musa@mail.com'].log.length === 1)
ok('a rejection needs a reason before reaching the server', !(await A().decide('musa@mail.com', 'reject', 'no')).ok)
const approved = await A().decide('musa@mail.com', 'approve', '')
ok('approval is the server’s decision, and the log shows it', approved.ok && A().byEmail['musa@mail.com'].status === 'approved' && A().byEmail['musa@mail.com'].log.at(-1).action === 'approved')

const saved = [...mem.entries()].filter(([k]) => k.includes('karta-driver-applications')).map(([, v]) => v).join('')
ok('no applicant details are kept in the browser', !saved.includes('LAG12345678') && !saved.includes('Zainab'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
