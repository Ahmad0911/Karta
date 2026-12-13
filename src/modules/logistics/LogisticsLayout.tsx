import { useEffect, useMemo } from 'react'
import { ListChecks, Route } from 'lucide-react'

import PortalLayout, { type PortalNavItem } from '@/layouts/PortalLayout'
import { useAuthStore } from '@/store/auth.store'
import { AUTH_API } from '@/store/auth.api'
import { useLogisticsStore } from './store/logistics.store'
import { useLogistics } from './hooks/useLogistics'
import { isActive } from './lib/deliveries'

export default function LogisticsLayout() {
  const user = useAuthStore((s) => s.user)!
  const { deliveries } = useLogistics()
  const syncDeliveries = useLogisticsStore((s) => s.syncDeliveries)

  // Production: new jobs arrive while the app is open, so keep them fresh.
  useEffect(() => {
    if (!AUTH_API) return
    void syncDeliveries()
    const refresh = () => { if (document.visibilityState === 'visible') void syncDeliveries() }
    const timer = setInterval(refresh, 20_000)
    document.addEventListener('visibilitychange', refresh)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [syncDeliveries])

  const nav = useMemo<PortalNavItem[]>(
    () => [
      { to: '/logistics', label: 'Today', icon: Route, end: true },
      {
        to: '/logistics/deliveries',
        label: 'Deliveries',
        icon: ListChecks,
        badge: deliveries.filter(isActive).length,
      },
    ],
    [deliveries],
  )

  return <PortalLayout title="Logistics" nav={nav} subtitle={user.email} />
}
