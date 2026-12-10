import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

import { uuid } from '@/lib/id'
import { safeStorage } from '@/lib/safeStorage'
import { apiPost } from '@/lib/api'
import { useAuthStore } from '@/store/auth.store'
import { AUTH_API, errorText } from '@/store/auth.api'
import { vendorIdFor } from '@/modules/catalog/vendorId'
import { useVendorStore } from '@/modules/vendors/store/vendor.store'
import type { VendorListing } from '@/modules/vendors/types'
import { CONTACT_MESSAGE, LIMITS, containsContactInfo } from './lib'
import { loadRequests, toRequest, type ApiRequest } from './remote'
import type { CustomRequest, RequestEvent } from './types'

/* -------------------------------------------------------------------------- */
/* Custom requests (MOCK of the requests service)                             */
/* -------------------------------------------------------------------------- */
/**
 * "First vendor to claim it wins" is decided inside ONE state update, so two
 * vendors can never both get it. On a real server this must be an atomic
 * database operation (a conditional UPDATE ... WHERE status = 'open', or a
 * unique constraint), because two requests can arrive at the same moment.
 */

type Result = { ok: true } | { ok: false; error: string }
type CreateResult = { ok: true; data: CustomRequest } | { ok: false; error: string }
/** Production builds talk to the server (a Promise); the demo store answers at once. `await` works for both. */
type MaybeAsync<T> = T | Promise<T>

export interface NewRequestInput {
  title: string
  description: string
  categoryId?: string
  room?: string
  styles: string[]
  dimensions?: string
  budgetMin?: number
  budgetMax?: number
  neededWithinDays?: number
  city: string
  state: string
  images: string[]
}

interface State {
  requests: CustomRequest[]
  /** Production: true once the server's copy has been loaded this session. */
  loaded: boolean
  /** Production: reload this customer's requests (or, for staff, every request) from the server. */
  syncRequests: () => Promise<void>

  create: (input: NewRequestInput) => MaybeAsync<CreateResult>
  close: (id: string) => MaybeAsync<Result>
  /** Staff only: record the quote a vendor gave Karta, and pass it to the customer. */
  adminOffer: (id: string, o: { vendorEmail: string; price: number; days: number; note: string }) => MaybeAsync<Result>
  respond: (id: string, decision: 'accept' | 'decline') => MaybeAsync<Result>
  adminRemove: (id: string, reason: string) => MaybeAsync<Result>

  /** Reopens timed-out offers and closes lapsed requests. Safe to call often. */
  sweep: () => void
  /** Called when a paid order contains a custom piece. */
  markOrdered: (listingId: string) => void
}

const now = () => new Date().toISOString()
const addMs = (ms: number) => new Date(Date.now() + ms).toISOString()
const norm = (e: string) => e.trim().toLowerCase()
const DAY = 86_400_000
const HOUR = 3_600_000
const isStaff = () => {
  const u = useAuthStore.getState().user
  return Boolean(u && (u.role === 'admin' || u.role === 'super_admin'))
}
const ev = (by: RequestEvent['by'], action: string, note?: string): RequestEvent => ({ id: uuid(), at: now(), by, action, note: note?.trim() || undefined })
const ACTIVE = ['open', 'claimed', 'accepted'] as const

export const useRequestsStore = create<State>()(
  persist(
    (set, get) => {
      const find = (id: string) => get().requests.find((r) => r.id === id)
      const patch = (id: string, fn: (r: CustomRequest) => CustomRequest) =>
        set((s) => ({ requests: s.requests.map((r) => (r.id === id ? { ...fn(r), updatedAt: now() } : r)) }))
      const mine = (id: string) => {
        const u = useAuthStore.getState().user
        const r = find(id)
        return u && r && norm(r.customerEmail) === norm(u.email) ? r : undefined
      }

      /** Production: show what the server holds. */
      const syncNow = async () => {
        const user = useAuthStore.getState().user
        if (!AUTH_API || !user) return
        try { set({ requests: await loadRequests(user), loaded: true }) } catch { /* keep what we have; the next poll retries */ }
      }
      /** Run a server call, then refresh so the screen shows what really happened. */
      const viaServer = async <T,>(run: () => Promise<T>): Promise<T | { ok: false; error: string }> => {
        try { const out = await run(); await syncNow(); return out } catch (e) { return { ok: false, error: errorText(e) } }
      }
      const kobo = (n: number | undefined) => (n === undefined ? undefined : Math.round(n * 100))

      return {
        requests: [],
        loaded: false,
        syncRequests: syncNow,

        create: (i) => {
          const u = useAuthStore.getState().user
          if (!u) return { ok: false, error: 'Please sign in to make a request.' }
          if (!u.phoneVerified) return { ok: false, error: 'Please verify your phone number first. Vendors need to be able to trust who is asking.' }

          const title = i.title.trim().replace(/\s+/g, ' ')
          const description = i.description.trim()
          if (title.length < LIMITS.title[0] || title.length > LIMITS.title[1]) return { ok: false, error: `Give your request a title of ${LIMITS.title[0]} to ${LIMITS.title[1]} characters.` }
          if (description.length < LIMITS.description[0]) return { ok: false, error: `Describe it in a little more detail (at least ${LIMITS.description[0]} characters).` }
          if (description.length > LIMITS.description[1]) return { ok: false, error: `Please keep the description under ${LIMITS.description[1]} characters.` }
          if (containsContactInfo(title) || containsContactInfo(description) || containsContactInfo(i.dimensions ?? '')) return { ok: false, error: CONTACT_MESSAGE }

          if (!i.state || i.city.trim().length < 2) return { ok: false, error: 'Tell vendors where it should be delivered (city and state).' }
          if (i.images.length > LIMITS.maxImages) return { ok: false, error: `You can add up to ${LIMITS.maxImages} images.` }

          const { budgetMin: lo, budgetMax: hi } = i
          for (const b of [lo, hi]) if (b !== undefined && (!Number.isInteger(b) || b < 1000)) return { ok: false, error: 'Budgets must be whole naira amounts of at least ₦1,000.' }
          if (lo !== undefined && hi !== undefined && hi < lo) return { ok: false, error: 'Your maximum budget can’t be lower than the minimum.' }

          if (AUTH_API) {
            // The server checks the active/daily limits itself.
            return viaServer(async () => {
              const r = await apiPost<ApiRequest>('/requests', {
                title, description, categoryId: i.categoryId || undefined, room: i.room || undefined, styles: i.styles,
                dimensions: i.dimensions?.trim() || undefined, city: i.city.trim(), state: i.state, images: i.images,
                budgetMinKobo: kobo(lo), budgetMaxKobo: kobo(hi), neededWithinDays: i.neededWithinDays,
              })
              return { ok: true as const, data: toRequest(r, u) }
            }) as Promise<CreateResult>
          }

          const email = norm(u.email)
          const all = get().requests.filter((r) => r.customerEmail === email)
          if (all.filter((r) => (ACTIVE as readonly string[]).includes(r.status)).length >= LIMITS.maxActive) return { ok: false, error: `You can have ${LIMITS.maxActive} active requests at a time. Close one to make another.` }
          if (all.filter((r) => Date.now() - +new Date(r.createdAt) < DAY).length >= LIMITS.maxPerDay) return { ok: false, error: 'You’ve made several requests today. Please try again tomorrow.' }

          const [first, ...rest] = u.name.trim().split(/\s+/)
          const req: CustomRequest = {
            id: `req_${uuid().slice(0, 8)}`,
            number: `REQ-${1001 + get().requests.length}`,
            customerEmail: email,
            customerLabel: rest.length ? `${first} ${rest[rest.length - 1][0].toUpperCase()}.` : first,
            city: i.city.trim(),
            state: i.state,
            title,
            description,
            categoryId: i.categoryId || undefined,
            room: i.room || undefined,
            styles: i.styles,
            dimensions: i.dimensions?.trim() || undefined,
            budgetMin: lo,
            budgetMax: hi,
            neededWithinDays: i.neededWithinDays,
            images: i.images,
            status: 'open',
            declinedBy: [],
            events: [ev('customer', 'Request posted')],
            createdAt: now(),
            updatedAt: now(),
            expiresAt: addMs(LIMITS.openDays * DAY),
          }
          set((s) => ({ requests: [req, ...s.requests] }))
          return { ok: true, data: req }
        },

        close: (id) => {
          if (AUTH_API) return viaServer(async () => { await apiPost(`/requests/${id}/close`); return { ok: true as const } })
          const r = mine(id)
          if (!r) return { ok: false, error: 'Request not found.' }
          if (r.status === 'ordered' || r.status === 'closed' || r.status === 'removed') return { ok: false, error: 'This request can no longer be closed.' }
          if (r.offer?.listingId) useVendorStore.getState().retireCustomListing(r.offer.vendorEmail, r.offer.listingId)
          patch(id, (x) => ({ ...x, status: 'closed', events: [...x.events, ev('customer', 'Closed by customer')] }))
          return { ok: true }
        },

        adminOffer: (id, { vendorEmail, price, days, note }) => {
          if (AUTH_API) {
            const text = note.trim()
            if (containsContactInfo(text)) return { ok: false, error: CONTACT_MESSAGE }
            return viaServer(async () => { await apiPost(`/admin/requests/${id}/offer`, { vendorEmail, priceKobo: kobo(price), days, note: text }); return { ok: true as const } })
          }
          if (!isStaff()) return { ok: false, error: 'Only Karta staff can send offers. Vendors and customers talk to Karta, never to each other.' }

          const email = norm(vendorEmail)
          const workspace = useVendorStore.getState().byEmail[email]
          if (workspace?.profile.status !== 'approved') return { ok: false, error: 'Choose a verified vendor.' }

          if (!Number.isInteger(price) || price < LIMITS.price[0] || price > LIMITS.price[1]) return { ok: false, error: 'Enter a price in whole naira (at least ₦1,000).' }
          if (!Number.isInteger(days) || days < LIMITS.days[0] || days > LIMITS.days[1]) return { ok: false, error: `Enter how many days it takes (${LIMITS.days[0]} to ${LIMITS.days[1]}).` }
          const text = note.trim()
          if (text.length < LIMITS.note[0] || text.length > LIMITS.note[1]) return { ok: false, error: `Add a note for the customer (${LIMITS.note[0]} to ${LIMITS.note[1]} characters).` }
          if (containsContactInfo(text)) return { ok: false, error: CONTACT_MESSAGE }

          let outcome: Result = { ok: false, error: 'Request not found.' }
          set((s) => ({
            requests: s.requests.map((r) => {
              if (r.id !== id) return r
              if (r.status !== 'open') { outcome = { ok: false, error: 'This request already has an offer or is closed.' }; return r }
              if (norm(r.customerEmail) === email) { outcome = { ok: false, error: 'A vendor can’t fulfil their own request.' }; return r }
              outcome = { ok: true }
              return {
                ...r,
                status: 'claimed' as const,
                offer: { vendorEmail: email, vendorId: vendorIdFor(email), vendorName: workspace.profile.business.name, price, days, note: text, at: now(), expiresAt: addMs(LIMITS.offerHours * HOUR) },
                events: [...r.events, ev('admin', 'Offer sent by Karta', `₦${price.toLocaleString('en-NG')} · ${days} days`)],
                updatedAt: now(),
              }
            }),
          }))
          return outcome
        },

        respond: (id, decision) => {
          if (AUTH_API) return viaServer(async () => { await apiPost(`/requests/${id}/respond`, { decision }); return { ok: true as const } })
          const r = mine(id)
          if (!r) return { ok: false, error: 'Request not found.' }
          if (r.status !== 'claimed' || !r.offer) return { ok: false, error: 'There is no offer to answer.' }

          if (new Date(r.offer.expiresAt).getTime() < Date.now()) {
            get().sweep()
            return { ok: false, error: 'This offer has expired and the request is open again.' }
          }

          if (decision === 'decline') {
            patch(id, (x) => ({ ...x, status: 'open', offer: undefined, declinedBy: [...x.declinedBy, x.offer!.vendorEmail], events: [...x.events, ev('customer', 'Offer declined')] }))
            return { ok: true }
          }

          // Accepting creates a piece only this customer can see and buy.
          const o = r.offer
          const listing: VendorListing = {
            id: `lst_c_${uuid().slice(0, 8)}`,
            sku: `KRT-CUSTOM-${r.number.slice(4)}`,
            name: `Custom: ${r.title}`,
            categoryId: r.categoryId ?? '',
            room: r.room ?? '',
            description: `${r.description}\n\nKarta’s note: ${o.note}`,
            material: 'Made to order',
            dimensions: r.dimensions ?? 'As agreed',
            colors: [],
            price: o.price,
            stock: 1,
            deliveryMinDays: o.days,
            deliveryMaxDays: o.days,
            assemblyAvailable: false,
            images: r.images,
            status: 'live',
            custom: { requestId: r.id, customerEmail: r.customerEmail },
            createdAt: now(),
            updatedAt: now(),
          }
          useVendorStore.getState().addCustomListing(o.vendorEmail, listing)
          patch(id, (x) => ({ ...x, status: 'accepted', expiresAt: addMs(LIMITS.acceptedDays * DAY), offer: { ...x.offer!, listingId: listing.id }, events: [...x.events, ev('customer', 'Offer accepted')] }))
          return { ok: true }
        },

        adminRemove: (id, reason) => {
          if (AUTH_API) return viaServer(async () => { await apiPost(`/admin/requests/${id}/remove`, { reason: reason.trim() }); return { ok: true as const } })
          if (!isStaff()) return { ok: false, error: 'Only Karta staff can remove requests.' }
          const r = find(id)
          if (!r) return { ok: false, error: 'Request not found.' }
          if (r.status === 'ordered') return { ok: false, error: 'This request already has a paid order.' }
          if (reason.trim().length < 10) return { ok: false, error: 'Record why it is being removed (at least 10 characters).' }
          if (r.offer?.listingId) useVendorStore.getState().retireCustomListing(r.offer.vendorEmail, r.offer.listingId)
          patch(id, (x) => ({ ...x, status: 'removed', removedReason: reason.trim(), events: [...x.events, ev('admin', 'Removed', reason)] }))
          return { ok: true }
        },

        sweep: () => {
          if (AUTH_API) { void syncNow(); return }
          const t = Date.now()
          const changed = get().requests.some(
            (r) => (r.status === 'claimed' && r.offer && +new Date(r.offer.expiresAt) < t) || (['open', 'accepted'].includes(r.status) && +new Date(r.expiresAt) < t),
          )
          if (!changed) return

          set((s) => ({
            requests: s.requests.map((r) => {
              if (r.status === 'claimed' && r.offer && +new Date(r.offer.expiresAt) < t) {
                return { ...r, status: 'open' as const, offer: undefined, declinedBy: [...r.declinedBy, r.offer.vendorEmail], events: [...r.events, ev('system', 'Offer timed out', 'The customer didn’t answer in time, so the request is back with Karta.')], updatedAt: now() }
              }
              if (['open', 'accepted'].includes(r.status) && +new Date(r.expiresAt) < t) {
                if (r.offer?.listingId) useVendorStore.getState().retireCustomListing(r.offer.vendorEmail, r.offer.listingId)
                return { ...r, status: 'closed' as const, events: [...r.events, ev('system', 'Expired')], updatedAt: now() }
              }
              return r
            }),
          }))
        },

        markOrdered: (listingId) =>
          set((s) => ({
            requests: s.requests.map((r) =>
              r.status === 'accepted' && r.offer?.listingId === listingId
                ? { ...r, status: 'ordered' as const, events: [...r.events, ev('system', 'Paid. The vendor will start making it.')], updatedAt: now() }
                : r,
            ),
          })),
      }
    },
    {
      name: 'karta-requests',
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      // Production keeps nothing about requests in the browser: the server is the only copy.
      partialize: (state) => (AUTH_API ? ({ requests: [] } as unknown as typeof state) : state),
    },
  ),
)
