// END-TO-END: the site's own store code against a REAL running backend (cookies and all).
//   cd backend && ADMIN_EMAIL=admin@karta.test ADMIN_NAME="Karta Admin" ADMIN_PASSWORD='Cedar-Lantern-Quartz-81' npm run create-admin
//   cd backend && EXPOSE_DEV_CODES=true PORT=3999 npm start        (separate terminal)
//   KARTA_API=http://localhost:3999/api KARTA_DEV=0 node --no-warnings --experimental-loader ./dev-tests/loader.mjs dev-tests/e2e.mjs
const mem = new Map()
globalThis.window = { localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) }, dispatchEvent: () => true, setTimeout }
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o?.detail } }
globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
let pass = 0, fail = 0
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n) } else { fail++; console.log('  ✗ FAIL:', n, x) } }

// A browser's cookie jar, one per person.
const jars = {}; let who = 'anon'
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const jar = (jars[who] ??= new Map())
  const headers = { ...(init.headers ?? {}) }
  if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const res = await realFetch(url, { ...init, headers })
  for (const c of res.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || v === '') jar.delete(k); else jar.set(k, v) }
  return res
}

const { useAuthStore } = await import('@/store/auth.store')
const { useVendorStore } = await import('@/modules/vendors/store/vendor.store')
const { useAdminVendors } = await import('@/modules/vendors/store/adminRemote')
const { useRemoteCatalogStore } = await import('@/modules/catalog/remote')
const { apiPost, API_BASE } = await import('@/lib/api')
const { useSupportStore } = await import('@/modules/support/support.store')
const { useRequestsStore } = await import('@/modules/requests/requests.store')
const { requestPasswordReset, resetPasswordWithCode } = await import('@/store/auth.api')
const { useApplicationsStore } = await import('@/modules/logistics/applications.store')
const A = () => useAuthStore.getState(), V = () => useVendorStore.getState()
const tag = Date.now().toString(36)
const PW = 'Cedar-Lantern-Quartz-81'
const phone = () => '080' + String(Math.floor(10000000 + Math.random() * 89999999))

async function verifyBoth() {
  for (const channel of ['email', 'phone']) {
    const r = await (await fetch(`${API_BASE}/verification/request`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-karta-client': 'web' }, body: JSON.stringify({ channel }) })).json()
    const c = await apiPost('/verification/confirm', { channel, code: r.devCode })
    if (!r.devCode || c.verified === false) throw new Error('verification failed ' + JSON.stringify(r))
  }
  A().refreshSession(); await new Promise(r => setTimeout(r, 300))
}

console.log('\nVendor signs up through the site’s own auth code')
who = 'vendor'
const vEmail = `ade-${tag}@shop.ng`, vPhone = phone()
const reg = await A().register({ name: 'Ade Okafor', email: vEmail, phone: vPhone, password: PW, role: 'vendor', businessName: `Ade Woodworks ${tag}` })
ok('registers as a vendor on the real server', reg.ok, reg.error)
ok('the user in the browser is the server’s record', A().user?.role === 'vendor' && A().user.email === vEmail)
await verifyBoth()
ok('email and phone verified on the server', A().user.emailVerified && A().user.phoneVerified, JSON.stringify(A().user))

console.log('\nVendor applies')
V().ensureWorkspace(A().user); await V().syncWorkspace()
ok('workspace loads from the server as a draft', V().byEmail[vEmail].profile.status === 'draft')
V().updateProfile(vEmail, p => ({ ...p,
  business: { ...p.business, type: 'individual', description: 'We craft solid walnut and oak furniture by hand in our Abuja workshop.', categoryIds: ['sofas'], address: '12 Workshop Road, Wuse', city: 'Abuja', state: 'FCT (Abuja)' },
  contact: { ...p.contact, person: 'Ade Okafor', phone: vPhone, email: vEmail },
  payout: { bankName: 'GTBank', accountNumber: '0123456789', accountName: 'Ade Okafor' },
  documents: [{ id: 'l1', kind: 'government_id', fileName: 'id.jpg', sizeKb: 120, uploadedAt: new Date().toISOString() }, { id: 'l2', kind: 'proof_of_address', fileName: 'bill.pdf', sizeKb: 90, uploadedAt: new Date().toISOString() }],
  agreedToTerms: true }))
const sub = await V().submitApplication(vEmail)
ok('the application is accepted by the real validation rules', sub.ok, sub.error)
ok('status is now under review (server decided)', V().byEmail[vEmail].profile.status === 'under_review')

console.log('\nAdmin verifies the vendor')
who = 'admin'
const login = await A().login('admin@karta.test', PW)
ok('admin signs in', login.ok && A().user.role === 'admin', login.error)
await useAdminVendors.getState().load(true)
const rec = useAdminVendors.getState().records.find(r => r.email === vEmail)
ok('admin sees the application with full details', !!rec && rec.workspace.profile.contact.phone === vPhone && rec.workspace.profile.documents.length === 2)
const approve = await V().decideApplication(vEmail, 'approve', '', 72)
ok('admin approves with a trust score', approve.ok, approve.error)
ok('the list now shows the vendor as approved', useAdminVendors.getState().records.find(r => r.email === vEmail).workspace.profile.status === 'approved')
await useAdminVendors.getState().loadHistory(vEmail)
ok('the decision trail is recorded', useAdminVendors.getState().records.find(r => r.email === vEmail).workspace.profile.verificationLog.length >= 2)

console.log('\nVendor lists a product')
who = 'vendor'; A().login(vEmail, PW).then(() => {}); await new Promise(r => setTimeout(r, 400))
await A().login(vEmail, PW); await V().syncWorkspace()
ok('the vendor is now approved on their own screens', V().byEmail[vEmail].profile.status === 'approved' && V().byEmail[vEmail].profile.trustScore === 72)
const draft = { name: `Walnut sofa ${tag}`, categoryId: 'sofas', room: 'living', description: 'A three-seater curved sofa with solid walnut legs and a washable linen cover.', material: 'Walnut and linen', dimensions: '210 × 95 × 80 cm', colors: [{ name: 'Sand', hex: '#d8cbb5' }], price: 450000, originalPrice: 520000, stock: 4, deliveryMinDays: 5, deliveryMaxDays: 10, assemblyAvailable: true, images: ['https://res.cloudinary.com/demo/image/upload/sofa.jpg'] }
const saved = await V().saveListing(vEmail, { draft, submitForReview: true })
ok('the listing is created, filled in and submitted', saved.ok && saved.data.status === 'in_review', saved.error)
ok('the price comes back in naira', saved.data.price === 450000 && saved.data.originalPrice === 520000)
const pid = saved.data.id

console.log('\nAdmin moderates it')
who = 'admin'; await A().login('admin@karta.test', PW)
await useAdminVendors.getState().load(true)
const queued = useAdminVendors.getState().records.find(r => r.email === vEmail).workspace.listings.find(l => l.id === pid)
ok('it appears in the moderation queue', queued?.status === 'in_review')
const mod = await V().moderateListing(vEmail, pid, 'approve', '')
ok('admin approves it', mod.ok, mod.error)

console.log('\nShoppers see it')
who = 'shopper'
await useRemoteCatalogStore.getState().load(true)
const p = useRemoteCatalogStore.getState().byId[pid]
ok('it is in the public catalogue, in naira, with the vendor’s business name', p?.price === 450000 && p.vendor.name === `Ade Woodworks ${tag}` && p.vendor.trustScore === 72, JSON.stringify(p))
ok('the vendor’s email is not exposed anywhere in it', !JSON.stringify(p).includes(vEmail))

console.log('\nKarta chat: vendor and customer each talk to Karta, never to each other')
const T = () => useSupportStore.getState()
who = 'vendor'; await A().login(vEmail, PW)
const vChat = await T().create({ subject: 'When is my first payout?', category: 'payment', message: 'Hello Karta, how do payouts work for new vendors?' })
ok('the vendor opens a chat with Karta', vChat.ok && vChat.data.requesterRole === 'vendor', vChat.error)

who = 'customer'
const cEmail = `chi-${tag}@mail.com`
await A().register({ name: 'Chidinma Okafor', email: cEmail, phone: phone(), password: PW, role: 'customer' })
const cChat = await T().create({ subject: 'About my custom sofa', category: 'other', message: 'Can the colour be changed to sand?' })
ok('the customer opens their own chat', cChat.ok && cChat.data.requesterRole === 'customer', cChat.error)
await T().syncTickets()
ok('the customer sees only their own chat', T().tickets.length === 1 && T().tickets[0].subject === 'About my custom sofa')

who = 'admin'; await A().login('admin@karta.test', PW); await T().syncTickets()
ok('staff see both, each labelled', T().tickets.some(t => t.requesterRole === 'vendor' && t.requesterEmail === vEmail) && T().tickets.some(t => t.requesterRole === 'customer' && t.requesterEmail === cEmail))
const toCust = T().tickets.find(t => t.requesterEmail === cEmail)
ok('staff reply to the customer', (await T().staffReply(toCust.id, 'Yes, sand is no problem.')).ok)
await T().staffReply(toCust.id, 'Internal: customer is a repeat buyer.', { internal: true })
const toVend = T().tickets.find(t => t.requesterEmail === vEmail)
ok('staff reply to the vendor', (await T().staffReply(toVend.id, 'Payouts are made 7 days after delivery.')).ok)

who = 'customer'; await A().login(cEmail, PW); await T().syncTickets()
const mine = T().tickets[0]
ok('the customer sees Karta’s reply and no internal note', mine.messages.some(m => m.from === 'staff' && /sand/.test(m.body)) && !mine.messages.some(m => m.internal) && !JSON.stringify(mine).includes('repeat buyer'))
ok('the customer never sees the vendor’s chat', T().tickets.every(t => t.requesterEmail === cEmail))
ok('the status says it is the customer’s turn', mine.status === 'pending')

who = 'vendor'; await A().login(vEmail, PW); await T().syncTickets()
ok('the vendor sees only their own chat and Karta’s answer', T().tickets.length === 1 && T().tickets[0].requesterEmail === vEmail && /7 days/.test(T().tickets[0].messages.at(-1).body))
const sneaky = await T().reply(toCust.id, 'Hi, I am messaging a customer')
ok('a vendor cannot write into a customer’s chat', !sneaky.ok)

console.log('\nCustom request: customer → Karta → vendor quote → customer buys a private piece')
const Q = () => useRequestsStore.getState()
who = 'customer'; await A().login(cEmail, PW); await verifyBoth()
const made = await Q().create({ title: 'Curved walnut sofa in sand', description: 'A curved three-seater sofa with walnut legs and a washable sand linen cover.', styles: ['Modern'], city: 'Abuja', state: 'FCT (Abuja)', images: [], budgetMin: 300000, budgetMax: 600000, categoryId: 'sofas', room: 'living', neededWithinDays: 45 })
ok('a verified customer posts a request', made.ok, made.error)
ok('it comes back from the server with the details intact', made.data.number.startsWith('REQ-') && made.data.categoryId === 'sofas' && made.data.budgetMax === 600000 && made.data.neededWithinDays === 45)
const reqId = made.data.id

who = 'vendor'; await A().login(vEmail, PW)
const vSees = await fetch(`${API_BASE}/requests`, { headers: { 'x-karta-client': 'web' } })
ok('a vendor cannot see any request', vSees.status === 403)

who = 'admin'; await A().login('admin@karta.test', PW); await Q().syncRequests()
const adminRow = Q().requests.find(r => r.id === reqId)
ok('staff see it with the customer’s details', adminRow?.customerEmail === cEmail)
const offered = await Q().adminOffer(reqId, { vendorEmail: vEmail, price: 450000, days: 21, note: 'Solid walnut with a washable sand cover, made to your photo.' })
ok('staff send the vendor’s quote as an offer', offered.ok, offered.error)
ok('staff cannot offer through a note with contact details', !(await Q().adminOffer(reqId, { vendorEmail: vEmail, price: 400000, days: 14, note: 'WhatsApp me for a better price' })).ok)

who = 'customer'; await A().login(cEmail, PW); await Q().syncRequests()
const claimed = Q().requests.find(r => r.id === reqId)
ok('the customer sees the offer: price, days and the vendor’s business name only', claimed.status === 'claimed' && claimed.offer.price === 450000 && claimed.offer.days === 21 && claimed.offer.vendorName === `Ade Woodworks ${tag}` && !JSON.stringify(claimed).includes(vEmail))
const accepted = await Q().respond(reqId, 'accept')
ok('the customer accepts', accepted.ok, accepted.error)
const lid = Q().requests.find(r => r.id === reqId).offer.listingId
ok('a private piece now exists for them', Q().requests.find(r => r.id === reqId).status === 'accepted' && !!lid)

await useRemoteCatalogStore.getState().fetchOne(lid)
const piece = useRemoteCatalogStore.getState().byId[lid]
ok('the customer can open it, at exactly the agreed price', piece?.price === 450000, JSON.stringify(piece))
const orderRes = await apiPost('/orders', { lines: [{ listingId: lid, qty: 1 }], ship: { state: 'FCT (Abuja)', city: 'Abuja', address: '12 Example Street, Wuse' } })
ok('they can start an order for it, and the server prices it', orderRes.subtotalKobo === 45_000_000, JSON.stringify(orderRes))
const chat = await useSupportStore.getState().create({ subject: 'Question about my sofa', category: 'request', message: 'Could the cover be slightly darker?', requestId: reqId })
ok('they can message Karta about this request', chat.ok && chat.data.requestId === reqId, chat.error)

who = 'shopper'
const stranger = await fetch(`${API_BASE}/catalog/${lid}`)
ok('nobody else can see the private piece', stranger.status === 404)
who = 'vendor'; await A().login(vEmail, PW)
const vendorProducts = await (await fetch(`${API_BASE}/vendor/listings`)).json()
ok('it is not mixed into the vendor’s own product list', !vendorProducts.listings.some(l => l.id === lid))

console.log('\nForgotten password')
who = 'anon'
const reset1 = await requestPasswordReset(cEmail)
ok('asking for a code works and a development code comes back', reset1.ok && /^\d{6}$/.test(reset1.devCode ?? ''), JSON.stringify(reset1))
const unknown = await requestPasswordReset(`nobody-${tag}@mail.com`)
ok('an email with no account gets the very same answer (and no code)', unknown.ok && !unknown.devCode)
const weakTry = await resetPasswordWithCode(cEmail, reset1.devCode, 'password123')
ok('a weak new password is refused', !weakTry.ok)
const wrong = await resetPasswordWithCode(cEmail, '000000', 'Brand-New-Passphrase-77')
ok('a wrong code is refused', !wrong.ok)
const NEW = 'Brand-New-Passphrase-77'
const good = await resetPasswordWithCode(cEmail, reset1.devCode, NEW)
ok('the right code and a strong password reset it', good.ok, good.error)
const reuse = await resetPasswordWithCode(cEmail, reset1.devCode, 'Another-Strong-Phrase-91')
ok('the same code cannot be used twice', !reuse.ok)
who = 'customer2'
ok('the old password no longer signs in', !(await A().login(cEmail, PW)).ok)
const back = await A().login(cEmail, NEW)
ok('the new password does', back.ok && A().user.email === cEmail, back.error)

console.log('\nBecoming a driver')
const AP = () => useApplicationsStore.getState()
who = 'applicant'
const dEmail = `musa-${tag}@mail.com`
await A().register({ name: 'Musa Danladi', email: dEmail, phone: phone(), password: PW, role: 'customer' })
const dphone = A().user.phone
const docs = [{ kind: 'government_id', fileName: 'nin.jpg', sizeKb: 220 }, { kind: 'drivers_licence', fileName: 'licence.pdf', sizeKb: 300 }, { kind: 'vehicle_papers', fileName: 'papers.png', sizeKb: 180 }]
const applied = await AP().submit(dEmail, { name: 'Musa Danladi', phone: dphone, state: 'FCT (Abuja)', city: 'Abuja', vehicle: 'van', plateNumber: 'ABC-123DE', licenceNumber: 'LAG12345678', experienceYears: '6', guarantorName: 'Hajiya Zainab', guarantorPhone: '08055556666', documents: docs, agreed: true })
ok('a new sign-up can apply straight away', applied.ok, applied.error)
who = 'admin'; await A().login('admin@karta.test', PW); await AP().syncApplications()
ok('staff see the application and that the phone is not verified yet', AP().byEmail[dEmail]?.status === 'under_review' && AP().byEmail[dEmail].phoneVerified === false)
const early = await AP().decide(dEmail, 'approve', '')
ok('approval waits for a verified phone', !early.ok, JSON.stringify(early))
who = 'applicant'; await A().login(dEmail, PW); await verifyBoth()
who = 'admin'; await A().login('admin@karta.test', PW); await AP().syncApplications()
const ap = await AP().decide(dEmail, 'approve', '')
ok('then staff approve it', ap.ok, ap.error)
who = 'applicant'; await A().login(dEmail, PW)
ok('the same account is now a driver', A().user.role === 'logistics', A().user.role)
const jobs = await (await fetch(`${API_BASE}/logistics/deliveries`)).json()
ok('and can open the driver screens’ data', Array.isArray(jobs.deliveries))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
