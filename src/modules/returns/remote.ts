import { useEffect } from 'react'

import { apiGet } from '@/lib/api'
import { AUTH_API } from '@/store/auth.api'
import { useAuthStore } from '@/store/auth.store'
import type { User } from '@/types'

import { useReturnsStore } from './returns.store'
import type { ReturnEvent, ReturnReason, ReturnRequest, ReturnStatus } from './types'

/**
 * Returns from the API (production builds). The server decides who may start one (the customer, after delivery,
 * within 7 days), who may answer it, and how much is refunded. Each side only receives its own notes.
 */
export interface ApiReturn {
  id: string; number: string; orderId: string; orderNumber: string; customerEmail?: string; customerLabel: string
  lines: { productId: string; name: string; qty: number; unitPriceKobo: number; vendorId: string; vendorName: string }[]
  reason: ReturnReason; details: string; photos: string[]; status: ReturnStatus
  vendorNote?: string; customerNote?: string; adminNote?: string
  refund?: { amountKobo: number; status: 'pending' | 'completed' | null; at: string | null; includesDelivery: boolean }
  events: { id: string; at: string; by: ReturnEvent['by']; action: string; note?: string }[]
  createdAt: string; updatedAt: string
}

const naira = (kobo: number) => Math.round(kobo / 100)

export const toReturn = (r: ApiReturn, me: Pick<User, 'email'>): ReturnRequest => ({
  id: r.id,
  number: r.number,
  orderId: r.orderId,
  orderNumber: r.orderNumber,
  customerEmail: (r.customerEmail ?? me.email).trim().toLowerCase(),
  customerLabel: r.customerLabel,
  lines: r.lines.map((l) => ({ productId: l.productId, name: l.name, qty: l.qty, unitPrice: naira(l.unitPriceKobo), vendorId: l.vendorId, vendorName: l.vendorName })),
  reason: r.reason,
  details: r.details,
  photos: r.photos,
  status: r.status,
  vendorNote: r.vendorNote,
  customerNote: r.customerNote,
  adminNote: r.adminNote,
  refund: r.refund ? { amount: naira(r.refund.amountKobo), status: r.refund.status ?? 'completed', provider: 'paystack', at: r.refund.at ?? r.updatedAt, includesDelivery: r.refund.includesDelivery } : undefined,
  events: r.events,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
})

export async function loadReturns(user: Pick<User, 'email' | 'role'>): Promise<ReturnRequest[]> {
  const path = user.role === 'admin' || user.role === 'super_admin' ? '/admin/returns' : user.role === 'vendor' ? '/vendor/returns' : user.role === 'customer' ? '/returns' : null
  if (!path) return []
  return (await apiGet<{ returns: ApiReturn[] }>(path)).returns.map((r) => toReturn(r, user))
}

/** Load on mount and refresh every 30 seconds while the tab is visible. Does nothing in demo builds. */
export function useReturnsSync(): void {
  const sync = useReturnsStore((s) => s.syncReturns)
  const signedIn = useAuthStore((s) => Boolean(s.user))
  useEffect(() => {
    if (!AUTH_API || !signedIn) return
    void sync()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void sync() }, 30_000)
    return () => clearInterval(timer)
  }, [sync, signedIn])
}
