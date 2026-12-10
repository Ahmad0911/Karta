// Run with KARTA_API=http://api.test/api and KARTA_DEV=0
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

const log = []; const bodies = []
let rows = []
let failNext = null
const json = (s, b) => new Response(b === undefined ? null : JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
const dto = (over = {}) => ({ id: 'r1', number: 'REQ-1001', status: 'open', title: 'Curved walnut sofa', description: 'A curved three-seater with walnut legs and a washable cover.', styles: ['Modern'], dimensions: '210 cm', images: [], city: 'Abuja', state: 'FCT (Abuja)', budgetMinKobo: 30_000_000, budgetMaxKobo: 60_000_000, categoryId: 'sofas', room: 'living', neededWithinDays: 45, offer: null, removedReason: null, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', events: [{ at: '2026-12-01T10:00:00.000Z', by: 'customer', action: 'Request posted', note: null }], ...over })
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace('http://api.test/api', ''); const method = init.method ?? 'GET'; const body = init.body ? JSON.parse(init.body) : undefined
  log.push(`${method} ${path}`); if (body) bodies.push(body)
  if (failNext) { const f = failNext; failNext = null; return f }
  let m
  if (method === 'GET' && path === '/requests') return json(200, { requests: rows })
  if (method === 'GET' && path === '/admin/requests') return json(200, { requests: rows.map(r => ({ ...r, customerEmail: 'chidinma@mail.com', customerName: 'Chidinma Okafor' })) })
  if (method === 'POST' && path === '/requests') { const r = dto({ title: body.title }); rows.unshift(r); return json(201, r) }
  if ((m = path.match(/^\/requests\/(\w+)\/respond$/))) { const r = rows.find(x => x.id === m[1]); if (body.decision === 'accept') { r.status = 'accepted'; r.offer.listingId = 'lst_1' } else { r.status = 'open'; r.offer = null }; return json(200, r) }
  if ((m = path.match(/^\/requests\/(\w+)\/close$/))) { rows.find(x => x.id === m[1]).status = 'closed'; return json(200, {}) }
  if ((m = path.match(/^\/admin\/requests\/(\w+)\/offer$/))) { const r = rows.find(x => x.id === m[1]); r.status = 'claimed'; r.offer = { vendorName: 'Ade Woodworks', priceKobo: body.priceKobo, days: body.days, note: body.note, at: '2026-12-02T10:00:00.000Z', expiresAt: '2026-12-05T10:00:00.000Z', listingId: null }; return json(200, r) }
  if ((m = path.match(/^\/admin\/requests\/(\w+)\/remove$/))) { const r = rows.find(x => x.id === m[1]); r.status = 'removed'; r.removedReason = body.reason; return json(200, r) }
  return json(404, { error: { code: 'not_found', message: 'nope' } })
}

const { useAuthStore } = await import('@/store/auth.store')
const { useRequestsStore } = await import('@/modules/requests/requests.store')
const R = () => useRequestsStore.getState()
const as = u => useAuthStore.setState({ user: u, isAuthenticated: !!u })
const cust = { id: 'c1', name: 'Chidinma Okafor', email: 'chidinma@mail.com', role: 'customer', phoneVerified: true }
const admin = { id: 'a1', name: 'Admin', email: 'admin@karta.test', role: 'admin' }
const input = { title: 'Curved walnut sofa', description: 'A curved three-seater with walnut legs and a washable cover.', styles: ['Modern'], city: 'Abuja', state: 'FCT (Abuja)', images: [], budgetMin: 300000, budgetMax: 600000, categoryId: 'sofas', room: 'living', neededWithinDays: 45 }

console.log('\nCustomer')
as(cust)
ok('an unverified phone is refused before reaching the server', (as({ ...cust, phoneVerified: false }), !(await R().create(input)).ok))
as(cust)
ok('contact details are refused before reaching the server', !(await R().create({ ...input, description: 'Call me on 08031234567 about this sofa please' })).ok && !log.includes('POST /requests'))
const made = await R().create(input)
ok('posting goes to the server', made.ok && log.includes('POST /requests'))
const sent = bodies.at(-1)
ok('budgets are sent in kobo and the new fields are included', sent.budgetMinKobo === 30_000_000 && sent.budgetMaxKobo === 60_000_000 && sent.categoryId === 'sofas' && sent.room === 'living' && sent.neededWithinDays === 45)
ok('the screen gets the server’s record, in naira', made.data.budgetMin === 300000 && made.data.budgetMax === 600000 && made.data.number === 'REQ-1001' && made.data.categoryId === 'sofas')
ok('the list is refreshed from the server', R().loaded && R().requests.length === 1)

console.log('\nKarta sends the offer')
as(admin); await R().syncRequests()
ok('staff load every request, with the customer shown as a label', R().requests[0].customerLabel === 'Chidinma O.' && R().requests[0].customerEmail === 'chidinma@mail.com')
const off = await R().adminOffer('r1', { vendorEmail: 'ade@shop.ng', price: 450000, days: 21, note: 'Solid walnut with a washable cover.' })
ok('the offer is sent in kobo', off.ok && bodies.at(-1).priceKobo === 45_000_000 && bodies.at(-1).days === 21)
ok('a note with a phone number never reaches the server', !(await R().adminOffer('r1', { vendorEmail: 'ade@shop.ng', price: 450000, days: 21, note: 'WhatsApp me for a cheaper price' })).ok)
ok('the request is now claimed, showing only the vendor’s business name', R().requests[0].status === 'claimed' && R().requests[0].offer.vendorName === 'Ade Woodworks' && R().requests[0].offer.vendorEmail === '' && R().requests[0].offer.price === 450000)

console.log('\nCustomer answers')
as(cust); await R().syncRequests()
ok('the customer sees the offer in naira with its deadline', R().requests[0].offer.price === 450000 && R().requests[0].offer.expiresAt === '2026-12-05T10:00:00.000Z')
ok('accepting is decided by the server and returns the private piece', (await R().respond('r1', 'accept')).ok && R().requests[0].status === 'accepted' && R().requests[0].offer.listingId === 'lst_1')
failNext = json(409, { error: { code: 'not_active', message: 'This request is already closed.' } })
const again = await R().close('r1')
ok('the server’s refusal is shown in plain words', !again.ok && /already closed/.test(again.error))
ok('closing goes through the server', (await R().close('r1')).ok && R().requests[0].status === 'closed')

console.log('\nStaff can remove a request')
as(admin); rows[0].status = 'open'
ok('removal sends the reason', (await R().adminRemove('r1', 'Contains abusive language')).ok && R().requests[0].status === 'removed' && R().requests[0].removedReason === 'Contains abusive language')

const saved = [...mem.entries()].filter(([k]) => k.includes('karta-requests')).map(([, v]) => v).join('')
ok('no request is kept in the browser', !saved.includes('walnut') && !saved.includes('Abuja'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
