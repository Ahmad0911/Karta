import { useEffect } from 'react'

import { apiGet } from '@/lib/api'
import { AUTH_API } from '@/store/auth.api'
import { useAuthStore } from '@/store/auth.store'
import type { User } from '@/types'

import { useReviewsStore } from './reviews.store'
import type { Review, ReviewTarget } from './types'

/**
 * Reviews from the API (production builds). Everyone gets the published ones (no emails, no orders); a customer also gets
 * their own, so "you've already reviewed this" survives a refresh; staff get everything, including hidden ones.
 */
export interface ApiReview {
  id: string; target: ReviewTarget; targetId: string; targetName: string; authorLabel: string; rating: number; body: string; createdAt: string
  reply?: { body: string; at: string | null }
  status?: 'published' | 'hidden'; hiddenReason?: string; orderId?: string; authorEmail?: string
}

export const toReview = (r: ApiReview): Review => ({
  id: r.id,
  target: r.target,
  targetId: r.targetId,
  targetName: r.targetName,
  orderId: r.orderId ?? '',
  authorEmail: (r.authorEmail ?? '').toLowerCase(),
  authorLabel: r.authorLabel,
  rating: r.rating as Review['rating'],
  body: r.body,
  createdAt: r.createdAt,
  status: r.status ?? 'published',
  hiddenReason: r.hiddenReason,
  reply: r.reply ? { body: r.reply.body, at: r.reply.at ?? r.createdAt } : undefined,
})

export async function loadReviews(user: Pick<User, 'role'> | null): Promise<Review[]> {
  if (user && (user.role === 'admin' || user.role === 'super_admin')) {
    return (await apiGet<{ reviews: ApiReview[] }>('/admin/reviews')).reviews.map(toReview)
  }
  const pub = (await apiGet<{ reviews: ApiReview[] }>('/reviews')).reviews.map(toReview)
  if (user?.role !== 'customer') return pub
  const mine = (await apiGet<{ reviews: ApiReview[] }>('/reviews/mine')).reviews.map(toReview)
  const mineById = new Map(mine.map((r) => [r.id, r]))
  // Their own copy carries the order, so the order page can tell what has been reviewed.
  return [...pub.map((r) => mineById.get(r.id) ?? r), ...mine.filter((r) => !pub.some((p) => p.id === r.id))]
}

/** Load once at start and again whenever the person signs in or out; refresh every 5 minutes while visible. */
export function useReviewsSync(): void {
  const sync = useReviewsStore((s) => s.syncReviews)
  const who = useAuthStore((s) => s.user?.id ?? 'anon')
  useEffect(() => {
    if (!AUTH_API) return
    void sync()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void sync() }, 300_000)
    return () => clearInterval(timer)
  }, [sync, who])
}
