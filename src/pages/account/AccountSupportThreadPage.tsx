import { Link, Navigate, useLocation, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'

import { Card } from '@/components/portal/ui'
import { useDocumentTitle } from '@/lib/useDocumentTitle'
import Thread from '@/modules/support/Thread'
import { useSupportStore } from '@/modules/support/support.store'
import { useSupportSync } from '@/modules/support/remote'
import { AUTH_API } from '@/store/auth.api'
import { useAuthStore } from '@/store/auth.store'

export default function AccountSupportThreadPage() {
  const { id } = useParams()
  const isVendor = useLocation().pathname.startsWith('/vendor')
  const base = isVendor ? '/vendor/support' : '/account/support'
  const me = useAuthStore((s) => s.user)!.email.trim().toLowerCase()
  const ticket = useSupportStore((s) => s.tickets.find((t) => t.id === id))
  const loaded = useSupportStore((s) => s.loaded)
  useSupportSync()
  useDocumentTitle(ticket ? ticket.number : 'Support')

  // Production: don't bounce the person away while the chats are still loading.
  if (AUTH_API && !ticket && !loaded) return <p className="py-12 text-center text-sm text-[#151b1c]/55">Loading…</p>

  // Someone else’s request looks exactly like a missing one.
  if (!ticket || ticket.requesterEmail !== me) return <Navigate to={base} replace />

  return (
    <main className={isVendor ? 'text-[#151b1c]' : 'min-h-screen bg-[#f8f6f1] text-[#151b1c]'}>
      <div className={isVendor ? 'max-w-3xl space-y-6' : 'container-x max-w-3xl space-y-6 py-12 sm:py-16'}>
        <Link to={base} className="inline-flex items-center gap-2 text-xs font-semibold text-[#151b1c]/55 hover:text-[#151b1c]"><ArrowLeft className="h-4 w-4" /> All requests</Link>
        <Card><Thread ticket={ticket} viewer="requester" /></Card>
      </div>
    </main>
  )
}
