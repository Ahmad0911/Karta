import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, RefreshCw, Truck } from 'lucide-react'

import { Card, EmptyState, FormField, Notice, PageHeader, StatusPill, inputClass, primaryBtn, secondaryBtn } from '@/components/portal/ui'
import { apiGet, apiPost } from '@/lib/api'
import { formatDate } from '@/lib/date'
import { useDocumentTitle } from '@/lib/useDocumentTitle'
import { DELIVERY_META, FAILURE_LABEL } from '@/modules/logistics/lib/deliveries'
import { toDelivery, type ApiDelivery } from '@/modules/logistics/store/remote'
import type { Delivery } from '@/modules/logistics/types'
import { errorText } from '@/store/auth.api'
import { toast } from '@/store/toast.store'

type Job = Delivery & { driverId?: string | null; driverName?: string }
interface Driver { id: string; name: string; disabled: boolean }
type Tab = 'assign' | 'road' | 'delivered' | 'all'

const isoDay = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

/** Give each ready order to a driver, follow it on the road, and help when a delivery goes wrong. Staff only. */
export default function AdminDeliveriesPage() {
  useDocumentTitle('Deliveries')

  const [jobs, setJobs] = useState<Job[] | null>(null)
  const [drivers, setDrivers] = useState<Driver[]>([])
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('assign')
  const [open, setOpen] = useState<string | null>(null)
  const [driverId, setDriverId] = useState('')
  const [date, setDate] = useState(isoDay())
  const [handling, setHandling] = useState('')
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const [d, dr] = await Promise.all([apiGet<{ deliveries: ApiDelivery[] }>('/admin/deliveries'), apiGet<{ drivers: Driver[] }>('/admin/drivers')])
      setJobs(d.deliveries.map((x) => ({ ...toDelivery(x), driverId: x.driverId, driverName: x.driverName })))
      setDrivers(dr.drivers)
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }, [])
  useEffect(() => {
    void load()
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 30_000)
    return () => clearInterval(t)
  }, [load])

  const needsDriver = (j: Job) => (j.status as string) === 'unassigned' || j.status === 'failed'
  const onRoad = (j: Job) => ['assigned', 'picked_up', 'in_transit', 'out_for_delivery'].includes(j.status)
  const list = useMemo(() => (jobs ?? []).filter((j) => (tab === 'all' ? true : tab === 'assign' ? needsDriver(j) : tab === 'road' ? onRoad(j) : j.status === 'delivered')), [jobs, tab])
  const counts = { assign: (jobs ?? []).filter(needsDriver).length, road: (jobs ?? []).filter(onRoad).length }

  const openAssign = (j: Job) => { setOpen(j.id); setDriverId(j.driverId ?? ''); setDate(isoDay()); setHandling(j.handlingNote ?? ''); setFormError('') }

  const assign = async (j: Job) => {
    if (!driverId) return setFormError('Choose a driver.')
    setBusy(true); setFormError('')
    try {
      await apiPost(`/admin/deliveries/${j.id}/assign`, { driverId, scheduledFor: date, handlingNote: handling.trim() || undefined })
      toast.success('Delivery assigned')
      setOpen(null)
      await load()
    } catch (e) {
      setFormError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const resend = async (j: Job) => {
    try { await apiPost(`/admin/deliveries/${j.id}/resend-code`); toast.success('A new code was texted to the customer') } catch (e) { toast.error(errorText(e)) }
  }

  const label = (j: Job) => ((j.status as string) === 'unassigned' ? { label: 'Needs a driver', tone: 'amber' as const } : DELIVERY_META[j.status])

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Operations"
        title="Deliveries"
        description="When a vendor marks an order ready, it appears here to be given to a driver. The customer’s delivery code is texted to them when the driver arrives, and the driver needs it to complete the delivery."
        actions={<button type="button" onClick={() => void load()} className={secondaryBtn}><RefreshCw className="mr-2 h-4 w-4" />Refresh</button>}
      />
      {error && <Notice tone="warning" title="Couldn’t load deliveries">{error}</Notice>}

      <div className="flex flex-wrap gap-2">
        {([['assign', `Needs a driver${counts.assign ? ` (${counts.assign})` : ''}`], ['road', `On the road${counts.road ? ` (${counts.road})` : ''}`], ['delivered', 'Delivered'], ['all', 'All']] as [Tab, string][]).map(([id, text]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`rounded-full border px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.12em] ${tab === id ? 'border-[#151b1c] bg-[#151b1c] text-white' : 'border-[#151b1c]/10 bg-white text-[#151b1c]/55 hover:border-[#151b1c]/25'}`}>{text}</button>
        ))}
      </div>

      {jobs === null && !error ? (
        <p className="py-12 text-center text-sm text-[#151b1c]/55">Loading…</p>
      ) : list.length === 0 ? (
        <Card><EmptyState icon={<Truck className="h-5 w-5" />} title={tab === 'assign' ? 'Nothing waiting for a driver' : 'Nothing here'} body={tab === 'assign' ? 'Orders appear here as soon as a vendor marks them ready for pickup.' : 'Deliveries in this state will appear here.'} /></Card>
      ) : (
        <ul className="space-y-4">
          {list.map((j) => {
            const m = label(j)
            return (
              <li key={j.id}>
                <Card className="space-y-4 p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-display text-xl tracking-tight">{j.orderNumber}</p>
                      <p className="mt-0.5 text-xs text-[#151b1c]/50">{j.vendorName} → {j.customerName}, {j.city}, {j.state}</p>
                    </div>
                    <StatusPill tone={m.tone}>{m.label}</StatusPill>
                  </div>

                  <p className="text-sm text-[#151b1c]/70">{j.items.join(' · ')}{j.assemblyRequested ? ' · assembly requested' : ''}</p>
                  <p className="text-xs text-[#151b1c]/50">Pickup: {j.pickupAddress || 'no address on file'} · Drop-off: {j.dropoffAddress}</p>
                  {j.driverName && <p className="text-xs text-[#151b1c]/55">Driver: <strong>{j.driverName}</strong>{j.scheduledFor ? ` · ${formatDate(j.scheduledFor)}` : ''}{j.attempts ? ` · ${j.attempts} attempt${j.attempts === 1 ? '' : 's'}` : ''}</p>}

                  {j.status === 'failed' && j.failureReason && (
                    <p className="flex items-start gap-2 rounded-xl bg-[#9b302d]/10 px-4 py-3 text-sm text-[#7b2421]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Last attempt failed: {FAILURE_LABEL[j.failureReason]}{j.failureNote ? `. ${j.failureNote}` : ''}. Reassign or ask the driver to retry.</p>
                  )}
                  {j.status === 'delivered' && j.proof && <p className="text-xs text-[#151b1c]/55">Received by <strong>{j.proof.recipientName}</strong>{j.proof.note ? `: ${j.proof.note}` : ''} · {formatDate(j.proof.deliveredAt)}</p>}

                  {open === j.id ? (
                    <div className="space-y-4 rounded-2xl bg-[#151b1c]/[0.03] p-4">
                      <div className="grid gap-4 sm:grid-cols-2">
                        <FormField id={`dr-${j.id}`} label="Driver">
                          <select id={`dr-${j.id}`} className={inputClass()} value={driverId} onChange={(e) => { setDriverId(e.target.value); setFormError('') }}>
                            <option value="">Choose a driver</option>
                            {drivers.filter((d) => !d.disabled).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                          </select>
                        </FormField>
                        <FormField id={`dt-${j.id}`} label="Delivery date">
                          <input id={`dt-${j.id}`} type="date" min={isoDay()} max={isoDay(30)} className={inputClass()} value={date} onChange={(e) => { setDate(e.target.value); setFormError('') }} />
                        </FormField>
                      </div>
                      <FormField id={`hn-${j.id}`} label="Handling note (optional)" hint="Shown to the driver, e.g. “Fragile glass top”.">
                        <input id={`hn-${j.id}`} className={inputClass()} value={handling} maxLength={200} onChange={(e) => setHandling(e.target.value)} />
                      </FormField>
                      {formError && <p role="alert" className="text-sm text-[#9b302d]">{formError}</p>}
                      <div className="flex justify-end gap-2">
                        <button type="button" className={secondaryBtn} onClick={() => setOpen(null)}>Cancel</button>
                        <button type="button" className={primaryBtn} disabled={busy} onClick={() => void assign(j)}>{busy ? 'Assigning…' : 'Assign driver'}</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap justify-end gap-2">
                      {j.status === 'out_for_delivery' && <button type="button" className={secondaryBtn} onClick={() => void resend(j)}>Resend customer’s code</button>}
                      {(needsDriver(j) || j.status === 'assigned') && <button type="button" className={primaryBtn} onClick={() => openAssign(j)}>{j.driverId ? 'Reassign…' : 'Assign driver…'}</button>}
                    </div>
                  )}
                </Card>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
