import { apiGet, apiPost } from '@/lib/api'
import { errorText } from '@/store/auth.api'

import type { Delivery, DeliveryStatus, FailureReason } from '../types'

/**
 * A driver's deliveries from the API (production builds). Karta operations give each job to a driver; the delivery
 * code goes to the CUSTOMER by SMS and is checked on the server, so it is never part of anything here.
 */
export type Result = { ok: true } | { ok: false; error: string }

export interface ApiDelivery {
  id: string; orderNumber: string; status: DeliveryStatus
  vendorName: string; pickupAddress: string; pickupPhone: string
  customerName: string; customerPhone: string; dropoffAddress: string; city: string; state: string
  items: string[]; assemblyRequested: boolean; handlingNote?: string
  scheduledFor: string | null; assignedAt: string | null; attempts: number
  failureReason?: FailureReason; failureNote?: string
  proof?: { recipientName: string; note?: string; photo?: string; deliveredAt: string }
  driverId?: string | null; driverName?: string
  events: { status: DeliveryStatus; at: string; note?: string }[]
}

export const toDelivery = (d: ApiDelivery): Delivery => ({
  id: d.id,
  orderNumber: d.orderNumber,
  status: d.status,
  vendorName: d.vendorName,
  pickupAddress: d.pickupAddress,
  pickupPhone: d.pickupPhone,
  customerName: d.customerName,
  customerPhone: d.customerPhone,
  dropoffAddress: d.dropoffAddress,
  city: d.city,
  state: d.state,
  items: d.items,
  assemblyRequested: d.assemblyRequested,
  handlingNote: d.handlingNote,
  scheduledFor: d.scheduledFor ?? '',
  assignedAt: d.assignedAt ?? '',
  attempts: d.attempts,
  failureReason: d.failureReason,
  failureNote: d.failureNote,
  deliveryCode: '', // the driver never has it
  proof: d.proof,
  events: d.events,
})

export async function loadDeliveries(): Promise<Delivery[]> {
  const r = await apiGet<{ deliveries: ApiDelivery[] }>('/logistics/deliveries')
  return r.deliveries.map(toDelivery)
}

const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: errorText(e) })

export async function advanceRemote(id: string): Promise<Result> {
  try { await apiPost(`/logistics/deliveries/${id}/advance`); return { ok: true } } catch (e) { return fail(e) }
}
export async function completeRemote(id: string, i: { code: string; recipientName: string; note?: string; photo?: string }): Promise<Result> {
  try {
    await apiPost(`/logistics/deliveries/${id}/complete`, { code: i.code.trim(), recipientName: i.recipientName.trim(), note: i.note?.trim() || undefined, photo: i.photo })
    return { ok: true }
  } catch (e) { return fail(e) }
}
export async function failRemote(id: string, reason: FailureReason, note: string): Promise<Result> {
  try { await apiPost(`/logistics/deliveries/${id}/fail`, { reason, note: note.trim() || undefined }); return { ok: true } } catch (e) { return fail(e) }
}
