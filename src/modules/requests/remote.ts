import { useEffect } from 'react'

import { apiGet } from '@/lib/api'
import { AUTH_API } from '@/store/auth.api'
import { useAuthStore } from '@/store/auth.store'
import type { User } from '@/types'

import { useRequestsStore } from './requests.store'
import type { CustomRequest, RequestEvent, RequestStatus } from './types'

/**
 * Custom requests from the API (production builds). Customers talk to Karta; Karta finds a vendor and passes the
 * offer on. The server enforces every rule (limits, who may offer, what a vendor can see).
 */
export interface ApiRequest {
  id: string; number: string; status: RequestStatus; title: string; description: string; styles: string[]; dimensions: string | null
  images: string[]; city: string; state: string; budgetMinKobo: number | null; budgetMaxKobo: number | null
  categoryId: string | null; room: string | null; neededWithinDays: number | null
  offer: { vendorName: string; priceKobo: number; days: number; note: string; at: string; expiresAt: string; listingId: string | null } | null
  removedReason: string | null; createdAt: string; updatedAt: string
  events: { at: string; by: RequestEvent['by']; action: string; note: string | null }[]
  customerEmail?: string; customerName?: string
}

const DAY = 86_400_000
const naira = (kobo: number) => Math.round(kobo / 100)

/** "Chidinma Okafor" → "Chidinma O." (the only form a vendor-facing screen would ever show). */
const label = (name: string) => {
  const [first = 'Customer', ...rest] = name.trim().split(/\s+/)
  return rest.length ? `${first} ${rest[rest.length - 1]![0]!.toUpperCase()}.` : first
}

export const toRequest = (r: ApiRequest, me: Pick<User, 'email' | 'name'>): CustomRequest => ({
  id: r.id,
  number: r.number,
  customerEmail: (r.customerEmail ?? me.email).trim().toLowerCase(),
  customerLabel: label(r.customerName ?? me.name),
  city: r.city,
  state: r.state,
  title: r.title,
  description: r.description,
  categoryId: r.categoryId ?? undefined,
  room: r.room ?? undefined,
  styles: r.styles,
  dimensions: r.dimensions ?? undefined,
  budgetMin: r.budgetMinKobo != null ? naira(r.budgetMinKobo) : undefined,
  budgetMax: r.budgetMaxKobo != null ? naira(r.budgetMaxKobo) : undefined,
  neededWithinDays: r.neededWithinDays ?? undefined,
  images: r.images,
  status: r.status,
  offer: r.offer
    ? { vendorEmail: '', vendorId: '', vendorName: r.offer.vendorName, price: naira(r.offer.priceKobo), days: r.offer.days, note: r.offer.note, at: r.offer.at, expiresAt: r.offer.expiresAt, listingId: r.offer.listingId ?? undefined }
    : undefined,
  declinedBy: [],
  removedReason: r.removedReason ?? undefined,
  events: r.events.map((e, i) => ({ id: `${r.id}-${i}`, at: e.at, by: e.by, action: e.action, note: e.note ?? undefined })),
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  expiresAt: new Date(+new Date(r.createdAt) + 30 * DAY).toISOString(),
})

export async function loadRequests(user: Pick<User, 'email' | 'name' | 'role'>): Promise<CustomRequest[]> {
  const staff = user.role === 'admin' || user.role === 'super_admin'
  if (!staff && user.role !== 'customer') return []
  const r = await apiGet<{ requests: ApiRequest[] }>(staff ? '/admin/requests' : '/requests')
  return r.requests.map((x) => toRequest(x, user))
}

/** Load on mount and refresh every 30 seconds while the tab is visible (an offer can arrive at any time). */
export function useRequestsSync(): void {
  const sync = useRequestsStore((s) => s.syncRequests)
  const signedIn = useAuthStore((s) => Boolean(s.user))
  useEffect(() => {
    if (!AUTH_API || !signedIn) return
    void sync()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void sync() }, 30_000)
    return () => clearInterval(timer)
  }, [sync, signedIn])
}
