import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

import { uuid } from '@/lib/id'
import { safeStorage } from '@/lib/safeStorage'
import { useAuthStore } from '@/store/auth.store'
import { useOrdersStore } from '@/modules/orders/orders.store'
import { apiPost } from '@/lib/api'
import { AUTH_API, errorText } from '@/store/auth.api'
import { loadTickets, toTicket, type ApiConversation } from './remote'

/* -------------------------------------------------------------------------- */
/* Support tickets (MOCK of the support service)                              */
/* -------------------------------------------------------------------------- */

export type TicketCategory = 'order' | 'payment' | 'delivery' | 'return' | 'account' | 'vendor' | 'request' | 'other'
export type RequesterRole = 'customer' | 'vendor'
export type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed'

export const CATEGORIES: Record<TicketCategory, string> = {
  order: 'My order',
  payment: 'Payment or refund',
  delivery: 'Delivery',
  return: 'A return',
  account: 'My account',
  vendor: 'A vendor',
  request: 'A custom request',
  other: 'Something else',
}

export const STATUS: Record<TicketStatus, { label: string; tone: 'amber' | 'blue' | 'green' | 'neutral' }> = {
  open: { label: 'Waiting for Karta', tone: 'amber' },
  pending: { label: 'Waiting for you', tone: 'blue' },
  resolved: { label: 'Resolved', tone: 'green' },
  closed: { label: 'Closed', tone: 'neutral' },
}

export interface TicketMessage {
  id: string
  from: 'requester' | 'staff'
  author: string
  body: string
  at: string
  /** Staff-only note. Never shown to the requester. */
  internal?: boolean
}

export interface SupportTicket {
  id: string
  number: string
  requesterEmail: string
  requesterName: string
  /** Who is on the other end of the chat with Karta. Vendors and customers never share a thread. */
  requesterRole: RequesterRole
  /** Set when the conversation is about a custom request. */
  requestId?: string
  subject: string
  category: TicketCategory
  orderId?: string
  status: TicketStatus
  messages: TicketMessage[]
  createdAt: string
  updatedAt: string
}

export const LIMITS = { maxOpen: 3, maxPerDay: 5, subject: [5, 120], body: [10, 2000] } as const

type Result = { ok: true } | { ok: false; error: string }
type CreateResult = { ok: true; data: SupportTicket } | { ok: false; error: string }
/** Production builds talk to the server (a Promise); the demo store answers at once. `await` works for both. */
type MaybeAsync<T> = T | Promise<T>

interface State {
  tickets: SupportTicket[]
  /** Production: true once the server's copy of the chats has been loaded this session. */
  loaded: boolean
  /** Production: reload this person's chats (or, for staff, the whole inbox) from the server. */
  syncTickets: () => Promise<void>
  create: (i: { subject: string; category: TicketCategory; message: string; orderId?: string; requestId?: string }) => MaybeAsync<CreateResult>
  /** Staff start a conversation with a customer or a vendor (for example about a custom request). */
  staffStart: (i: { requesterEmail: string; requesterName: string; requesterRole: RequesterRole; subject: string; category: TicketCategory; message: string; requestId?: string }) => MaybeAsync<CreateResult>
  reply: (id: string, body: string) => MaybeAsync<Result>
  close: (id: string) => MaybeAsync<Result>
  staffReply: (id: string, body: string, opts?: { internal?: boolean; status?: TicketStatus }) => MaybeAsync<Result>
  staffSetStatus: (id: string, status: TicketStatus) => MaybeAsync<Result>
}

const now = () => new Date().toISOString()
const norm = (e: string) => e.trim().toLowerCase()
const isStaff = () => {
  const u = useAuthStore.getState().user
  return Boolean(u && (u.role === 'admin' || u.role === 'super_admin'))
}

export const useSupportStore = create<State>()(
  persist(
    (set, get) => {
      const find = (id: string) => get().tickets.find((t) => t.id === id)
      const update = (id: string, fn: (t: SupportTicket) => SupportTicket) =>
        set((s) => ({ tickets: s.tickets.map((t) => (t.id === id ? { ...fn(t), updatedAt: now() } : t)) }))
      const mineOnly = (id: string) => {
        const u = useAuthStore.getState().user
        const t = find(id)
        return u && t && norm(t.requesterEmail) === norm(u.email) ? t : undefined
      }

      /** Production: show what the server holds. */
      const syncNow = async () => {
        const user = useAuthStore.getState().user
        if (!AUTH_API || !user) return
        try { set({ tickets: await loadTickets(user), loaded: true }) } catch { /* keep what we have; the next poll retries */ }
      }
      /** Run a server call, then refresh the chats so the screen shows what really happened. */
      const viaServer = async <T,>(run: () => Promise<T>): Promise<T | { ok: false; error: string }> => {
        try { const out = await run(); await syncNow(); return out } catch (e) { return { ok: false, error: errorText(e) } }
      }

      return {
        tickets: [],
        loaded: false,
        syncTickets: syncNow,

        create: ({ subject, category, message, orderId, requestId }) => {
          const u = useAuthStore.getState().user
          if (!u) return { ok: false, error: 'Please sign in to contact support.' }

          const sub = subject.trim().replace(/\s+/g, ' ')
          const body = message.trim()
          if (sub.length < LIMITS.subject[0] || sub.length > LIMITS.subject[1]) return { ok: false, error: `Give your request a subject of ${LIMITS.subject[0]} to ${LIMITS.subject[1]} characters.` }
          if (body.length < LIMITS.body[0]) return { ok: false, error: `Please add a few more details (at least ${LIMITS.body[0]} characters).` }
          if (body.length > LIMITS.body[1]) return { ok: false, error: `Please keep your message under ${LIMITS.body[1]} characters.` }

          const role: RequesterRole = u.role === 'vendor' ? 'vendor' : 'customer'
          if (u.role === 'admin' || u.role === 'super_admin') return { ok: false, error: 'Staff reply from the support inbox.' }

          if (AUTH_API) {
            // The server enforces its own limits and checks the order/request really belong to this customer.
            return viaServer(async () => {
              const c = await apiPost<ApiConversation>('/conversations', { subject: sub, category, message: body, ...(role === 'customer' ? { ...(orderId ? { orderId } : {}), ...(requestId ? { requestId } : {}) } : {}) })
              return { ok: true as const, data: toTicket(c, u) }
            }) as Promise<CreateResult>
          }

          if (orderId && role === 'customer') {
            const order = useOrdersStore.getState().orders.find((o) => o.id === orderId)
            if (!order || norm(order.customerEmail) !== norm(u.email)) return { ok: false, error: 'That order isn’t on your account.' }
          }

          const mine = get().tickets.filter((t) => norm(t.requesterEmail) === norm(u.email))
          const open = mine.filter((t) => t.status === 'open' || t.status === 'pending')
          if (open.length >= LIMITS.maxOpen) return { ok: false, error: `You already have ${LIMITS.maxOpen} open requests. Please wait for a reply or close one first.` }
          if (mine.filter((t) => Date.now() - +new Date(t.createdAt) < 86_400_000).length >= LIMITS.maxPerDay) return { ok: false, error: 'You’ve sent several requests today. Please wait for our replies.' }
          if (open.some((t) => t.subject.toLowerCase() === sub.toLowerCase())) return { ok: false, error: 'You already have an open request with this subject. Reply to it instead.' }

          const ticket: SupportTicket = {
            id: `tkt_${uuid().slice(0, 8)}`,
            number: `SUP-${1001 + get().tickets.length}`,
            requesterEmail: norm(u.email),
            requesterName: u.name,
            requesterRole: role,
            requestId: role === 'customer' ? requestId : undefined,
            subject: sub,
            category,
            orderId: role === 'customer' ? orderId : undefined,
            status: 'open',
            messages: [{ id: uuid(), from: 'requester', author: u.name, body, at: now() }],
            createdAt: now(),
            updatedAt: now(),
          }
          set((s) => ({ tickets: [ticket, ...s.tickets] }))
          return { ok: true, data: ticket }
        },

        reply: (id, body) => {
          if (AUTH_API) {
            const text = body.trim()
            if (text.length < 2 || text.length > LIMITS.body[1]) return { ok: false, error: 'Write a message of up to 2,000 characters.' }
            return viaServer(async () => { await apiPost(`/conversations/${id}/messages`, { message: text }); return { ok: true as const } })
          }
          const t = mineOnly(id)
          if (!t) return { ok: false, error: 'Request not found.' }
          if (t.status === 'closed') return { ok: false, error: 'This request is closed. Please start a new one.' }
          const text = body.trim()
          if (text.length < 2 || text.length > LIMITS.body[1]) return { ok: false, error: 'Write a message of up to 2,000 characters.' }
          const u = useAuthStore.getState().user!
          // Replying to a resolved request reopens it.
          update(id, (x) => ({ ...x, status: 'open', messages: [...x.messages, { id: uuid(), from: 'requester', author: u.name, body: text, at: now() }] }))
          return { ok: true }
        },

        close: (id) => {
          if (AUTH_API) return viaServer(async () => { await apiPost(`/conversations/${id}/close`); return { ok: true as const } })
          const t = mineOnly(id)
          if (!t) return { ok: false, error: 'Request not found.' }
          if (t.status === 'closed') return { ok: true }
          update(id, (x) => ({ ...x, status: 'closed' }))
          return { ok: true }
        },

        staffReply: (id, body, opts) => {
          if (AUTH_API) {
            const text = body.trim()
            if (text.length < 2 || text.length > LIMITS.body[1]) return { ok: false, error: 'Write a message of up to 2,000 characters.' }
            return viaServer(async () => {
              await apiPost(`/admin/conversations/${id}/messages`, { message: text, internal: opts?.internal || undefined })
              // The server marks it "waiting for the customer"; honour a different choice (e.g. reply and resolve).
              if (!opts?.internal && opts?.status && opts.status !== 'pending') await apiPost(`/admin/conversations/${id}/status`, { status: opts.status })
              return { ok: true as const }
            })
          }
          if (!isStaff()) return { ok: false, error: 'Only Karta staff can reply to support requests.' }
          const t = find(id)
          if (!t) return { ok: false, error: 'Request not found.' }
          const text = body.trim()
          if (text.length < 2 || text.length > LIMITS.body[1]) return { ok: false, error: 'Write a message of up to 2,000 characters.' }
          update(id, (x) => ({
            ...x,
            // Internal notes never change what the customer sees or the status.
            status: opts?.internal ? x.status : opts?.status ?? 'pending',
            messages: [...x.messages, { id: uuid(), from: 'staff', author: 'Karta Support', body: text, at: now(), internal: opts?.internal || undefined }],
          }))
          return { ok: true }
        },

        staffStart: ({ requesterEmail, requesterName, requesterRole, subject, category, message, requestId }) => {
          if (AUTH_API) {
            const sub = subject.trim().replace(/\s+/g, ' ')
            return viaServer(async () => {
              const c = await apiPost<ApiConversation>('/admin/conversations', { requesterEmail, subject: sub, category, message: message.trim(), ...(requestId ? { requestId } : {}) })
              return { ok: true as const, data: toTicket({ ...c, requesterName: c.requesterName ?? requesterName, requesterRole: c.requesterRole ?? requesterRole, requestId: c.requestId ?? null }, useAuthStore.getState().user!) }
            }) as Promise<CreateResult>
          }
          if (!isStaff()) return { ok: false, error: 'Only Karta staff can start a conversation.' }
          const sub = subject.trim().replace(/\s+/g, ' ')
          const body = message.trim()
          if (sub.length < LIMITS.subject[0] || sub.length > LIMITS.subject[1]) return { ok: false, error: `Give it a subject of ${LIMITS.subject[0]} to ${LIMITS.subject[1]} characters.` }
          if (body.length < 2 || body.length > LIMITS.body[1]) return { ok: false, error: 'Write a message of up to 2,000 characters.' }
          const ticket: SupportTicket = {
            id: `tkt_${uuid().slice(0, 8)}`,
            number: `SUP-${1001 + get().tickets.length}`,
            requesterEmail: norm(requesterEmail),
            requesterName,
            requesterRole,
            requestId,
            subject: sub,
            category,
            status: 'pending',
            messages: [{ id: uuid(), from: 'staff', author: 'Karta Support', body, at: now() }],
            createdAt: now(),
            updatedAt: now(),
          }
          set((s) => ({ tickets: [ticket, ...s.tickets] }))
          return { ok: true, data: ticket }
        },

        staffSetStatus: (id, status) => {
          if (AUTH_API) return viaServer(async () => { await apiPost(`/admin/conversations/${id}/status`, { status }); return { ok: true as const } })
          if (!isStaff()) return { ok: false, error: 'Only Karta staff can change a request’s status.' }
          if (!find(id)) return { ok: false, error: 'Request not found.' }
          update(id, (x) => ({ ...x, status }))
          return { ok: true }
        },
      }
    },
    {
      name: 'karta-support',
      version: 2,
      storage: createJSONStorage(() => safeStorage),
      // Production keeps nothing in the browser: private conversations live only on the server.
      partialize: (state) => (AUTH_API ? ({ tickets: [] } as unknown as typeof state) : state),
      migrate: (persisted) => {
        const st = persisted as { tickets?: SupportTicket[] }
        return { ...st, tickets: (st.tickets ?? []).map((t) => ({ ...t, requesterRole: t.requesterRole ?? 'customer' })) } as never
      },
    },
  ),
)

/** What the requester is allowed to see: staff-only notes are removed. */
export const visibleMessages = (t: SupportTicket, viewer: 'requester' | 'staff') =>
  viewer === 'staff' ? t.messages : t.messages.filter((m) => !m.internal)
