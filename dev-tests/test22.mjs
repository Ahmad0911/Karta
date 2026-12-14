// Run with KARTA_API=http://api.test/api and KARTA_DEV=0
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

const log = []; const bodies = []
const pub = (id, over = {}) => ({ id, target: 'vendor', targetId: 'v1', targetName: 'Ade Woodworks', authorLabel: 'Tunde A.', rating: 5, body: 'Prompt delivery and a lovely finish.', createdAt: '2026-12-01T10:00:00.000Z', ...over })
let publicRows = [pub('r1'), pub('r2', { rating: 3, authorLabel: 'Amina G.' })]
let mineRows = [{ ...pub('r2', { rating: 3, authorLabel: 'Amina G.' }), orderId: 'ord1' }]
let staffRows = [{ ...pub('r1'), status: 'published', orderId: 'o9', authorEmail: 'tunde@mail.com' }, { ...pub('r3', { rating: 1 }), status: 'hidden', hiddenReason: 'Personal attack', orderId: 'o8', authorEmail: 'x@mail.com' }]
let failNext = null
const json = (s, b) => new Response(b === undefined ? null : JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace('http://api.test/api', ''); const method = init.method ?? 'GET'; const body = init.body ? JSON.parse(init.body) : undefined
  log.push(`${method} ${path}`); if (body) bodies.push(body)
  if (failNext) { const f = failNext; failNext = null; return f }
  let m
  if (method === 'GET' && path === '/reviews') return json(200, { reviews: publicRows })
  if (method === 'GET' && path === '/reviews/mine') return json(200, { reviews: mineRows })
  if (method === 'GET' && path === '/admin/reviews') return json(200, { reviews: staffRows })
  if (method === 'POST' && path === '/reviews') { const r = pub('r9', { rating: body.rating, body: body.body, authorLabel: 'Chidinma O.' }); publicRows.unshift(r); mineRows.unshift({ ...r, orderId: body.orderId }); return json(201, r) }
  if ((m = path.match(/^\/admin\/reviews\/(\w+)\/hide$/))) { const r = staffRows.find(x => x.id === m[1]); r.status = 'hidden'; r.hiddenReason = body.reason; return json(200, r) }
  if ((m = path.match(/^\/admin\/reviews\/(\w+)\/unhide$/))) { const r = staffRows.find(x => x.id === m[1]); r.status = 'published'; delete r.hiddenReason; return json(200, r) }
  if ((m = path.match(/^\/admin\/reviews\/(\w+)\/reply$/))) { const r = staffRows.find(x => x.id === m[1]); r.reply = { body: body.body, at: '2026-12-02T10:00:00.000Z' }; return json(200, r) }
  return json(404, { error: { code: 'not_found', message: 'nope' } })
}

const { useAuthStore } = await import('@/store/auth.store')
const { useReviewsStore } = await import('@/modules/reviews/reviews.store')
const { summarize } = await import('@/modules/reviews/lib')
const R = () => useReviewsStore.getState()
const as = u => useAuthStore.setState({ user: u, isAuthenticated: !!u })

console.log('\nShoppers')
as(null); await R().syncReviews()
ok('everyone gets the published reviews', R().reviews.length === 2 && R().reviews.every(r => r.status === 'published'))
ok('the public copy has no email and no order', R().reviews.every(r => r.authorEmail === '' && r.orderId === ''))
ok('ratings are worked out from them', summarize(R().reviews.filter(r => r.targetId === 'v1')).average === 4 && summarize(R().reviews).count === 2)

console.log('\nCustomer')
as({ id: 'c1', name: 'Chidinma Okafor', email: 'chidinma@mail.com', role: 'customer' })
await R().syncReviews()
ok('their own review carries the order, so the order page can tell it has been reviewed', R().reviews.find(r => r.id === 'r2').orderId === 'ord1' && R().reviews.length === 2)
ok('a missing star rating is refused before reaching the server', !(await R().submit({ orderId: 'ord2', target: 'vendor', targetId: 'v1', rating: 0, body: 'A lovely sofa, thank you!' })).ok)
ok('a too-short review is refused before reaching the server', !(await R().submit({ orderId: 'ord2', target: 'vendor', targetId: 'v1', rating: 5, body: 'nice' })).ok && !log.includes('POST /reviews'))
const sent = await R().submit({ orderId: 'ord2', target: 'vendor', targetId: 'v1', rating: 5, body: '  A lovely sofa, thank you!  ' })
ok('a review goes to the server, trimmed', sent.ok && bodies.at(-1).body === 'A lovely sofa, thank you!' && bodies.at(-1).orderId === 'ord2')
ok('the new review appears at once, with the order attached', R().reviews.some(r => r.id === 'r9' && r.orderId === 'ord2'))
failNext = json(409, { error: { code: 'already_reviewed', message: 'You’ve already reviewed this order.' } })
const again = await R().submit({ orderId: 'ord2', target: 'vendor', targetId: 'v1', rating: 4, body: 'Trying to review it twice, sorry.' })
ok('the server’s refusal is shown in plain words', !again.ok && /already reviewed/.test(again.error))
failNext = json(403, { error: { code: 'not_delivered', message: 'You can review once this part of your order has been delivered.' } })
ok('"not delivered yet" is explained', /delivered/.test((await R().submit({ orderId: 'ord3', target: 'vendor', targetId: 'v1', rating: 4, body: 'Too early to review this one.' })).error))

console.log('\nKarta staff')
as({ id: 'a1', name: 'Admin', email: 'admin@karta.test', role: 'admin' })
await R().syncReviews()
ok('staff see everything, including hidden reviews and the reason', R().reviews.length === 2 && R().reviews.find(r => r.id === 'r3').status === 'hidden' && R().reviews.find(r => r.id === 'r3').hiddenReason === 'Personal attack')
ok('hiding needs a reason before reaching the server', !(await R().setHidden('r1', true, 'no')).ok)
ok('hiding records the reason', (await R().setHidden('r1', true, 'Contains abusive language')).ok && R().reviews.find(r => r.id === 'r1').status === 'hidden')
ok('a hidden review can be restored', (await R().setHidden('r1', false)).ok && R().reviews.find(r => r.id === 'r1').status === 'published')
ok('staff reply once, the reply is shown', (await R().reply('r1', 'Thank you for choosing Karta.')).ok && R().reviews.find(r => r.id === 'r1').reply.body === 'Thank you for choosing Karta.')
ok('a too-short reply is refused', !(await R().reply('r1', 'ok')).ok)

const saved = [...mem.entries()].filter(([k]) => k.includes('karta-reviews')).map(([, v]) => v).join('')
ok('no review is kept in the browser', !saved.includes('lovely') && !saved.includes('Personal attack'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
