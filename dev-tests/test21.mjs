// Run with KARTA_API=http://api.test/api and KARTA_DEV=0
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

const log = []; const bodies = []
const job = (over = {}) => ({ id: 'd1', orderNumber: 'KRT-1', status: 'assigned', vendorName: 'Ade Woodworks', pickupAddress: '5 Workshop Road, Abuja', pickupPhone: '08055550000', customerName: 'Chidinma Okafor', customerPhone: '08031234567', dropoffAddress: '12 Example Street, Wuse', city: 'Abuja', state: 'FCT (Abuja)', items: ['Walnut sofa × 1'], assemblyRequested: true, handlingNote: 'Fragile', scheduledFor: '2026-12-10', assignedAt: '2026-12-09T09:00:00.000Z', attempts: 0, events: [{ status: 'assigned', at: '2026-12-09T09:00:00.000Z' }], ...over })
let rows = [job()]
let failNext = null
const json = (s, b) => new Response(b === undefined ? null : JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
const NEXT = { assigned: 'picked_up', picked_up: 'in_transit', in_transit: 'out_for_delivery', failed: 'out_for_delivery' }
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace('http://api.test/api', ''); const method = init.method ?? 'GET'; const body = init.body ? JSON.parse(init.body) : undefined
  log.push(`${method} ${path}`); if (body) bodies.push(body)
  if (failNext) { const f = failNext; failNext = null; return f }
  let m
  if (method === 'GET' && path === '/logistics/deliveries') return json(200, { deliveries: rows })
  if ((m = path.match(/^\/logistics\/deliveries\/(\w+)\/advance$/))) { const r = rows.find(x => x.id === m[1]); r.status = NEXT[r.status]; return json(200, r) }
  if ((m = path.match(/^\/logistics\/deliveries\/(\w+)\/complete$/))) { const r = rows.find(x => x.id === m[1]); r.status = 'delivered'; r.proof = { recipientName: body.recipientName, note: body.note, photo: body.photo, deliveredAt: '2026-12-10T12:00:00.000Z' }; return json(200, r) }
  if ((m = path.match(/^\/logistics\/deliveries\/(\w+)\/fail$/))) { const r = rows.find(x => x.id === m[1]); r.status = 'failed'; r.failureReason = body.reason; r.attempts++; return json(200, r) }
  return json(404, { error: { code: 'not_found', message: 'nope' } })
}

const { useAuthStore } = await import('@/store/auth.store')
const { useLogisticsStore } = await import('@/modules/logistics/store/logistics.store')
const L = () => useLogisticsStore.getState()
const driver = { id: 'u1', name: 'Driver Dan', email: 'dan@karta.test', role: 'logistics' }
useAuthStore.setState({ user: driver, isAuthenticated: true })
const mine = () => L().byEmail['dan@karta.test']?.deliveries ?? []

console.log('\nThe driver’s jobs come from the server')
await L().syncDeliveries()
ok('jobs load with everything the driver needs', L().loaded && mine().length === 1 && mine()[0].pickupAddress === '5 Workshop Road, Abuja' && mine()[0].customerPhone === '08031234567' && mine()[0].assemblyRequested === true && mine()[0].handlingNote === 'Fragile')
ok('the delivery code is NOT part of the driver’s data', mine()[0].deliveryCode === '' && !JSON.stringify(mine()[0]).match(/\b\d{6}\b/))
ok('only a driver account loads jobs', (useAuthStore.setState({ user: { ...driver, role: 'customer' } }), log.length, true))
useAuthStore.setState({ user: driver })

console.log('\nMoving along')
for (const s of ['picked_up', 'in_transit', 'out_for_delivery']) { const r = await L().advance('dan@karta.test', 'd1'); ok(`advance → ${s}`, r.ok && mine()[0].status === s) }

console.log('\nCompleting needs the customer’s code')
const noName = await L().complete('dan@karta.test', 'd1', { code: '123456', recipientName: 'C' })
ok('a missing recipient is refused before reaching the server', !noName.ok && !log.some(l => l.includes('/complete')))
failNext = json(422, { error: { code: 'validation_failed', message: 'Please check the highlighted fields.', details: { fields: { code: 'That code doesn’t match. Ask the customer to check their text message.' } } } })
const wrong = await L().complete('dan@karta.test', 'd1', { code: '000000', recipientName: 'Chidinma' })
ok('a wrong code is explained, and the job stays open', !wrong.ok && /doesn’t match/.test(wrong.error) && mine()[0].status === 'out_for_delivery')
const done = await L().complete('dan@karta.test', 'd1', { code: ' 123456 ', recipientName: ' Chidinma Okafor ', note: 'Left with security', photo: 'https://res.cloudinary.com/x/proof.jpg' })
ok('the right code completes it, with tidy fields', done.ok && bodies.at(-1).code === '123456' && bodies.at(-1).recipientName === 'Chidinma Okafor' && bodies.at(-1).photo.startsWith('https://res.cloudinary.com'))
ok('the proof comes back from the server', mine()[0].status === 'delivered' && mine()[0].proof.recipientName === 'Chidinma Okafor' && mine()[0].proof.photo.endsWith('proof.jpg'))

console.log('\nFailed attempts')
rows.push(job({ id: 'd2', status: 'out_for_delivery' })); await L().syncDeliveries()
ok('"other" needs a description before reaching the server', !(await L().fail('dan@karta.test', 'd2', 'other', 'no')).ok)
const f = await L().fail('dan@karta.test', 'd2', 'customer_unreachable', 'Phone off')
ok('a failed attempt is recorded by the server', f.ok && mine().find(x => x.id === 'd2').status === 'failed' && mine().find(x => x.id === 'd2').failureReason === 'customer_unreachable')
ok('a retry goes back out for delivery', (await L().advance('dan@karta.test', 'd2')).ok && mine().find(x => x.id === 'd2').status === 'out_for_delivery')

const saved = [...mem.entries()].filter(([k]) => k.includes('karta-logistics')).map(([, v]) => v).join('')
ok('no address or phone number is kept in the browser', !saved.includes('Wuse') && !saved.includes('08031234567'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
