// Run with KARTA_API=http://api.test/api and KARTA_DEV=0
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

const log = []; const bodies = []
const ret = (over = {}) => ({ id: 'r1', number: 'RET-1001', orderId: 'ord1', orderNumber: 'KRT-1', customerLabel: 'Chidinma O.', lines: [{ productId: 'lst1', name: 'Walnut sofa', qty: 1, unitPriceKobo: 10_000_000, vendorId: 'v1', vendorName: 'Ade Woodworks' }], reason: 'damaged', details: 'The leg arrived cracked.', photos: ['https://res.cloudinary.com/x/a.jpg'], status: 'requested', events: [{ id: 'e1', at: '2026-12-01T10:00:00.000Z', by: 'customer', action: 'Return requested', note: 'The leg arrived cracked.' }], createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ...over })
let rows = []
let failNext = null
const json = (s, b) => new Response(b === undefined ? null : JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace('http://api.test/api', ''); const method = init.method ?? 'GET'; const body = init.body ? JSON.parse(init.body) : undefined
  log.push(`${method} ${path}`); if (body) bodies.push(body)
  if (failNext) { const f = failNext; failNext = null; return f }
  let m
  if (method === 'GET' && ['/returns', '/vendor/returns', '/admin/returns'].includes(path)) return json(200, { returns: rows })
  if (method === 'POST' && path === '/returns') { const r = ret(); rows.unshift(r); return json(201, r) }
  if ((m = path.match(/^\/returns\/(\w+)\/escalate$/))) { const r = rows.find(x => x.id === m[1]); r.status = 'escalated'; r.customerNote = body.note; return json(200, r) }
  if ((m = path.match(/^\/returns\/(\w+)\/cancel$/))) { rows.find(x => x.id === m[1]).status = 'closed'; return json(200, {}) }
  if ((m = path.match(/^\/vendor\/returns\/(\w+)\/decide$/))) { const r = rows.find(x => x.id === m[1]); r.status = body.decision === 'approve' ? 'approved' : 'rejected'; r.vendorNote = body.note; return json(200, r) }
  if ((m = path.match(/^\/admin\/returns\/(\w+)\/decide$/))) { const r = rows.find(x => x.id === m[1]); r.status = body.decision === 'uphold' ? 'approved' : 'closed'; r.adminNote = body.note; return json(200, r) }
  if ((m = path.match(/^\/admin\/returns\/(\w+)\/received$/))) { rows.find(x => x.id === m[1]).status = 'received'; return json(200, {}) }
  if ((m = path.match(/^\/admin\/returns\/(\w+)\/refund$/))) { const r = rows.find(x => x.id === m[1]); r.status = 'refunded'; r.refund = { amountKobo: 11_500_000, status: 'completed', at: '2026-12-03T10:00:00.000Z', includesDelivery: true }; return json(200, r) }
  return json(404, { error: { code: 'not_found', message: 'nope' } })
}

const { useAuthStore } = await import('@/store/auth.store')
const { useReturnsStore } = await import('@/modules/returns/returns.store')
const R = () => useReturnsStore.getState()
const as = u => useAuthStore.setState({ user: u, isAuthenticated: !!u })
const cust = { id: 'c1', name: 'Chidinma Okafor', email: 'chidinma@mail.com', role: 'customer' }
const input = { orderId: 'ord1', items: [{ productId: 'lst1', qty: 1 }], reason: 'damaged', details: 'The leg arrived cracked.', photos: ['https://res.cloudinary.com/x/a.jpg'] }

console.log('\nCustomer asks for a return')
as(cust)
ok('a fault with no photo is refused before reaching the server', !(await R().create({ ...input, photos: [] })).ok && !log.includes('POST /returns'))
ok('a vague description is refused before reaching the server', !(await R().create({ ...input, details: 'bad' })).ok)
ok('nothing chosen is refused', !(await R().create({ ...input, items: [] })).ok)
const made = await R().create(input)
ok('the request goes to the server with the listing ids', made.ok && bodies.at(-1).items[0].listingId === 'lst1' && bodies.at(-1).reason === 'damaged')
ok('the screen gets the server’s record, prices in naira', made.data.number === 'RET-1001' && made.data.lines[0].unitPrice === 100000 && made.data.customerEmail === 'chidinma@mail.com')
ok('the list is refreshed from the server', R().loaded && R().returns.length === 1)
failNext = json(403, { error: { code: 'window_closed', message: 'The return window for these items has closed.' } })
const late = await R().create(input)
ok('the server’s refusal is shown in plain words', !late.ok && /window/.test(late.error))

console.log('\nVendor answers')
as({ id: 'v1', name: 'Ade', email: 'ade@shop.ng', role: 'vendor' }); await R().syncReturns()
ok('a decline needs an explanation before reaching the server', !(await R().vendorDecide('r1', 'reject', 'no')).ok)
ok('a vendor can approve with no note', (await R().vendorDecide('r1', 'approve', '')).ok && R().returns[0].status === 'approved')

console.log('\nEscalation')
rows[0].status = 'rejected'
as(cust); await R().syncReturns()
ok('escalating needs a reason', !(await R().escalate('r1', 'short')).ok)
ok('a declined return can be escalated', (await R().escalate('r1', 'It was damaged when it arrived')).ok && R().returns[0].status === 'escalated')

console.log('\nKarta decides and refunds')
as({ id: 'a1', name: 'Admin', email: 'admin@karta.test', role: 'admin' }); await R().syncReturns()
ok('a decision needs a recorded reason', !(await R().adminDecide('r1', 'uphold', 'ok')).ok)
ok('upholding approves it', (await R().adminDecide('r1', 'uphold', 'The photos clearly show damage.')).ok && R().returns[0].status === 'approved')
ok('marking it received goes through the server', (await R().markReceived('r1')).ok && R().returns[0].status === 'received')
const refunded = await R().issueRefund('r1')
ok('the refund is issued by the server, which works out the amount', refunded.ok && R().returns[0].status === 'refunded' && R().returns[0].refund.amount === 115000 && R().returns[0].refund.includesDelivery === true)
ok('the customer’s cancel goes through the server', (await (async () => { as(cust); rows[0].status = 'requested'; await R().syncReturns(); return R().cancel('r1') })()).ok)

const saved = [...mem.entries()].filter(([k]) => k.includes('karta-returns')).map(([, v]) => v).join('')
ok('no return is kept in the browser', !saved.includes('cracked') && !saved.includes('Walnut'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
