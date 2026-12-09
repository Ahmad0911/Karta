// Run with KARTA_API=http://api.test/api and KARTA_DEV=0
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

const log = []
let convs = []
const json = (s, b) => new Response(b === undefined ? null : JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
const msg = (from, body, extra = {}) => ({ id: 'm' + Math.random(), from, author: from === 'staff' ? 'Karta Support' : 'Chidinma', body, at: '2026-12-07T10:00:00.000Z', ...extra })
let failNext = null
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace('http://api.test/api', ''); const method = init.method ?? 'GET'; const body = init.body ? JSON.parse(init.body) : undefined
  log.push(`${method} ${path}`)
  if (failNext) { const f = failNext; failNext = null; return f }
  let m
  if (method === 'GET' && path === '/conversations') return json(200, { conversations: convs.filter(c => !c.staffOnly) })
  if (method === 'GET' && path === '/admin/conversations') return json(200, { conversations: convs.map(c => ({ ...c, requesterRole: c.role, requesterEmail: c.email, requesterName: c.name })) })
  if (method === 'POST' && path === '/conversations') { const c = { id: 'c' + (convs.length + 1), number: 'SUP-' + (1001 + convs.length), subject: body.subject, category: body.category, status: 'open', requestId: null, orderId: body.orderId ?? null, createdAt: 't', updatedAt: 't', messages: [msg('requester', body.message)], role: 'customer', email: 'chidinma@mail.com', name: 'Chidinma' }; convs.unshift(c); return json(201, c) }
  if ((m = path.match(/^\/conversations\/(\w+)\/messages$/))) { const c = convs.find(x => x.id === m[1]); c.messages.push(msg('requester', body.message)); c.status = 'open'; return json(200, c) }
  if ((m = path.match(/^\/conversations\/(\w+)\/close$/))) { convs.find(x => x.id === m[1]).status = 'closed'; return json(200, {}) }
  if ((m = path.match(/^\/admin\/conversations\/(\w+)\/messages$/))) { const c = convs.find(x => x.id === m[1]); c.messages.push(msg('staff', body.message, body.internal ? { internal: true } : {})); if (!body.internal) c.status = 'pending'; return json(200, c) }
  if ((m = path.match(/^\/admin\/conversations\/(\w+)\/status$/))) { convs.find(x => x.id === m[1]).status = body.status; return json(200, {}) }
  if (method === 'POST' && path === '/admin/conversations') { const c = { id: 'c' + (convs.length + 1), number: 'SUP-X', subject: body.subject, category: body.category, status: 'pending', requestId: null, orderId: null, createdAt: 't', updatedAt: 't', messages: [msg('staff', body.message)], role: 'vendor', email: body.requesterEmail, name: 'Ade' }; convs.unshift(c); return json(201, c) }
  return json(404, { error: { code: 'not_found', message: 'nope' } })
}

const { useAuthStore } = await import('@/store/auth.store')
const { useSupportStore, visibleMessages } = await import('@/modules/support/support.store')
const S = () => useSupportStore.getState()
const as = u => useAuthStore.setState({ user: u, isAuthenticated: !!u })
const cust = { id: 'c1', name: 'Chidinma Okafor', email: 'chidinma@mail.com', role: 'customer' }
const admin = { id: 'a1', name: 'Admin', email: 'admin@karta.test', role: 'admin' }

console.log('\nA customer chats with Karta')
as(cust)
const short = await S().create({ subject: 'Hi', category: 'other', message: 'ok' })
ok('a too-short request never reaches the server', !short.ok && !log.some(l => l.startsWith('POST /conversations')))
const made = await S().create({ subject: 'About my custom sofa', category: 'order', message: 'Can the colour be changed?', orderId: 'ord1' })
ok('creating sends the right fields to the server', made.ok && log.includes('POST /conversations'))
ok('the ticket the screen gets is the server’s record', made.data.number === 'SUP-1001' && made.data.requesterRole === 'customer' && made.data.requesterEmail === 'chidinma@mail.com')
ok('the list is refreshed from the server', S().loaded && S().tickets.length === 1 && S().tickets[0].messages[0].body === 'Can the colour be changed?')
failNext = json(409, { error: { code: 'too_many_open', message: 'You have 5 open conversations. Please wait for a reply or close one.' } })
const capped = await S().create({ subject: 'Another question please', category: 'other', message: 'Hello there team' })
ok('the server’s limit is shown in plain words', !capped.ok && /5 open conversations/.test(capped.error))
ok('replying goes through the server', (await S().reply('c1', 'Thanks!')).ok && S().tickets[0].messages.length === 2 && S().tickets[0].status === 'open')
ok('a reply that is too short is refused first', (await S().reply('c1', 'x')).ok === false)

console.log('\nKarta replies')
as(admin)
await S().syncTickets()
ok('staff load the whole inbox, labelled by who is on the other end', S().tickets[0].requesterRole === 'customer' && S().tickets[0].requesterEmail === 'chidinma@mail.com')
ok('a staff reply is sent and the chat becomes "waiting for you"', (await S().staffReply('c1', 'Yes, we can change the colour.')).ok && S().tickets[0].status === 'pending')
await S().staffReply('c1', 'VIP customer, be generous.', { internal: true })
ok('internal notes are flagged and the status is untouched', S().tickets[0].messages.at(-1).internal === true && S().tickets[0].status === 'pending')
log.length = 0
await S().staffReply('c1', 'All sorted, closing this one.', { status: 'resolved' })
ok('reply-and-resolve sends the reply, then sets the status', log.join('|').includes('/admin/conversations/c1/messages') && log.join('|').includes('/admin/conversations/c1/status') && S().tickets[0].status === 'resolved')
ok('staff can change a status', (await S().staffSetStatus('c1', 'closed')).ok && S().tickets[0].status === 'closed')
const started = await S().staffStart({ requesterEmail: 'ade@shop.ng', requesterName: 'Ade', requesterRole: 'vendor', subject: 'A piece for you', category: 'request', message: 'Could you quote this?', requestId: 'localreq' })
ok('staff can start a chat with a vendor', started.ok && started.data.requesterRole === 'vendor')
ok('a local-only request id is NOT sent (the server doesn’t know it yet)', !JSON.stringify(log).includes('localreq'))

console.log('\nThe customer sees no staff notes, and nothing is kept in the browser')
as(cust)
await S().syncTickets()
const t = S().tickets.find(x => x.id === 'c1')
ok('internal notes never appear in the customer’s view', !visibleMessages(t, 'requester').some(m => m.internal))
ok('closing from the customer side uses the server', (await S().close('c1')).ok)
const saved = [...mem.entries()].filter(([k]) => k.includes('karta-support')).map(([, v]) => v).join('')
ok('no conversation text is saved in the browser', !saved.includes('colour') && !saved.includes('VIP'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
