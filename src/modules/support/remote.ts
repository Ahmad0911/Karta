import { useEffect } from 'react'

import { apiGet } from '@/lib/api'
import { AUTH_API } from '@/store/auth.api'
import { useAuthStore } from '@/store/auth.store'
import type { User } from '@/types'

import { useSupportStore, type SupportTicket, type RequesterRole, type TicketCategory, type TicketStatus } from './support.store'

/** Karta chat from the API (production builds): customers and vendors each talk to Karta, never to each other. */
interface ApiMessage { id: string; from: 'requester' | 'staff'; author: string; body: string; at: string; internal?: boolean }
export interface ApiConversation {
  id: string; number: string; subject: string; category: TicketCategory; status: TicketStatus
  requestId: string | null; orderId: string | null; createdAt: string; updatedAt: string; messages: ApiMessage[]
  requesterRole?: RequesterRole; requesterEmail?: string; requesterName?: string
}

export const toTicket = (c: ApiConversation, me: Pick<User, 'email' | 'name' | 'role'>): SupportTicket => ({
  id: c.id,
  number: c.number,
  requesterEmail: (c.requesterEmail ?? me.email).toLowerCase(),
  requesterName: c.requesterName ?? me.name,
  requesterRole: c.requesterRole ?? (me.role === 'vendor' ? 'vendor' : 'customer'),
  requestId: c.requestId ?? undefined,
  subject: c.subject,
  category: c.category,
  orderId: c.orderId ?? undefined,
  status: c.status,
  messages: c.messages.map((m) => ({ id: m.id, from: m.from, author: m.author, body: m.body, at: m.at, internal: m.internal || undefined })),
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
})

export async function loadTickets(user: Pick<User, 'email' | 'name' | 'role'>): Promise<SupportTicket[]> {
  const staff = user.role === 'admin' || user.role === 'super_admin'
  const r = await apiGet<{ conversations: ApiConversation[] }>(staff ? '/admin/conversations' : '/conversations')
  return r.conversations.map((c) => toTicket(c, user))
}

/**
 * Keep the open chats up to date: load on mount, then every 20 seconds while the tab is visible,
 * so a reply from Karta (or a customer) shows up without refreshing. Does nothing in demo builds.
 */
export function useSupportSync(): void {
  const sync = useSupportStore((s) => s.syncTickets)
  const signedIn = useAuthStore((s) => Boolean(s.user))
  useEffect(() => {
    if (!AUTH_API || !signedIn) return
    void sync()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void sync() }, 20_000)
    return () => clearInterval(timer)
  }, [sync, signedIn])
}
