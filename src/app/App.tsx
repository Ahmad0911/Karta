import { lazy, Suspense, useEffect } from 'react'
import {
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom'

import PublicLayout from '@/layouts/PublicLayout'
import AuthLayout from '@/layouts/AuthLayout'

import RequireAuth from '@/components/layout/RequireAuth'
import { useReviewsSync } from '@/modules/reviews/remote'

import HomePage from '@/pages/public/HomePage'
const ShopPage = lazy(() => import('@/pages/public/ShopPage'))
const ProductPage = lazy(() => import('@/pages/public/ProductPage'))
const CartPage = lazy(() => import('@/pages/public/CartPage'))
const WishlistPage = lazy(() => import('@/pages/public/WishlistPage'))
const ContactPage = lazy(() => import('@/pages/public/ContactPage'))
const HelpPage = lazy(() => import('@/pages/public/HelpPage'))
const TrackOrderPage = lazy(() => import('@/pages/public/TrackOrderPage'))
const BecomeVendorPage = lazy(() => import('@/pages/public/BecomeVendorPage'))
const ContentPage = lazy(() => import('@/pages/public/ContentPage'))
const AccountHomePage = lazy(() => import('@/pages/public/AccountHomePage'))
import NotFoundPage from '@/pages/public/NotFoundPage'

const VendorLayout = lazy(() => import('@/modules/vendors/VendorLayout'))
const VendorDashboardPage = lazy(() => import('@/pages/vendor/VendorDashboardPage'))
const VendorOnboardingPage = lazy(() => import('@/pages/vendor/VendorOnboardingPage'))
const VendorProductsPage = lazy(() => import('@/pages/vendor/VendorProductsPage'))
const VendorProductFormPage = lazy(() => import('@/pages/vendor/VendorProductFormPage'))
const VendorOrdersPage = lazy(() => import('@/pages/vendor/VendorOrdersPage'))
const VendorOrderDetailPage = lazy(() => import('@/pages/vendor/VendorOrderDetailPage'))
const VendorPayoutsPage = lazy(() => import('@/pages/vendor/VendorPayoutsPage'))
const VendorInsightsPage = lazy(() => import('@/pages/vendor/VendorInsightsPage'))
const VendorSettingsPage = lazy(() => import('@/pages/vendor/VendorSettingsPage'))

const LogisticsLayout = lazy(() => import('@/modules/logistics/LogisticsLayout'))
const LogisticsDashboardPage = lazy(() => import('@/pages/logistics/LogisticsDashboardPage'))
const LogisticsDeliveriesPage = lazy(() => import('@/pages/logistics/LogisticsDeliveriesPage'))
const LogisticsDeliveryDetailPage = lazy(() => import('@/pages/logistics/LogisticsDeliveryDetailPage'))

const VendorReviewsPage = lazy(() => import('@/pages/vendor/VendorReviewsPage'))

const AdminLayout = lazy(() => import('@/modules/admin/AdminLayout'))
const AdminDashboardPage = lazy(() => import('@/pages/admin/AdminDashboardPage'))
const AdminVendorsPage = lazy(() => import('@/pages/admin/AdminVendorsPage'))
const AdminVendorDetailPage = lazy(() => import('@/pages/admin/AdminVendorDetailPage'))
const AdminDeliveriesPage = lazy(() => import('@/pages/admin/AdminDeliveriesPage'))
const AdminOrdersPage = lazy(() => import('@/pages/admin/AdminOrdersPage'))
const AdminPayoutsPage = lazy(() => import('@/pages/admin/AdminPayoutsPage'))
const AdminListingsPage = lazy(() => import('@/pages/admin/AdminListingsPage'))
const AdminReviewsPage = lazy(() => import('@/pages/admin/AdminReviewsPage'))
const AdminStaffPage = lazy(() => import('@/pages/admin/AdminStaffPage'))
const AdminDriverApplicationsPage = lazy(() => import('@/pages/admin/AdminDriverApplicationsPage'))
const ApplyLogisticsPage = lazy(() => import('@/pages/auth/ApplyLogisticsPage'))
const ForgotPasswordPage = lazy(() => import('@/pages/auth/ForgotPasswordPage'))
const AccountReturnsPage = lazy(() => import('@/pages/account/AccountReturnsPage'))
const AccountReturnNewPage = lazy(() => import('@/pages/account/AccountReturnNewPage'))
const AccountReturnDetailPage = lazy(() => import('@/pages/account/AccountReturnDetailPage'))
const AccountSupportPage = lazy(() => import('@/pages/account/AccountSupportPage'))
const AccountSupportNewPage = lazy(() => import('@/pages/account/AccountSupportNewPage'))
const AccountSupportThreadPage = lazy(() => import('@/pages/account/AccountSupportThreadPage'))
const VendorReturnsPage = lazy(() => import('@/pages/vendor/VendorReturnsPage'))
const AdminReturnsPage = lazy(() => import('@/pages/admin/AdminReturnsPage'))
const AdminSupportPage = lazy(() => import('@/pages/admin/AdminSupportPage'))
const AdminRequestsPage = lazy(() => import('@/pages/admin/AdminRequestsPage'))
const RequestNewPage = lazy(() => import('@/pages/requests/RequestNewPage'))
const AccountRequestsPage = lazy(() => import('@/pages/account/AccountRequestsPage'))
const AccountRequestDetailPage = lazy(() => import('@/pages/account/AccountRequestDetailPage'))
const ChangePasswordPage = lazy(() => import('@/pages/account/ChangePasswordPage'))
const AccountSettingsPage = lazy(() => import('@/pages/account/AccountSettingsPage'))

const CheckoutPage = lazy(() => import('@/pages/checkout/CheckoutPage'))
const CheckoutReturnPage = lazy(() => import('@/pages/checkout/CheckoutReturnPage'))
const AccountOrdersPage = lazy(() => import('@/pages/account/AccountOrdersPage'))
const AccountOrderDetailPage = lazy(() => import('@/pages/account/AccountOrderDetailPage'))
const VendorProfilePage = lazy(() => import('@/pages/public/VendorProfilePage'))

const LoginPage = lazy(() => import('@/pages/auth/LoginPage'))
const RegisterPage = lazy(() => import('@/pages/auth/RegisterPage'))

import type { Role } from '@/types'

/* -------------------------------------------------------------------------- */
/* Scroll restoration                                                         */
/* -------------------------------------------------------------------------- */

function ScrollToTop() {
  const { pathname } = useLocation()

  useEffect(() => {
    // Let in-page anchors (#section) scroll natively.
    if (window.location.hash) return

    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [pathname])

  return null
}

/* -------------------------------------------------------------------------- */
/* Guards                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Layout route that protects every child route with one RequireAuth.
 * Use it to guard a whole section (for example /account/*) once.
 */
function Guard({ roles }: { roles?: Role[] }) {
  return (
    <RequireAuth roles={roles}>
      <Outlet />
    </RequireAuth>
  )
}

/* -------------------------------------------------------------------------- */
/* Application                                                                */
/* -------------------------------------------------------------------------- */

export default function App() {
  useReviewsSync() // production: ratings on the shop and vendor pages come from the server
  return (
    <>
      <ScrollToTop />

      <Suspense fallback={<div className="min-h-[60vh]" aria-busy="true" />}>
      <Routes>
        <Route element={<PublicLayout />}>
          {/* Storefront */}
          <Route index element={<HomePage />} />
          <Route path="shop" element={<ShopPage />} />
          <Route path="product/:id" element={<ProductPage />} />
          <Route path="cart" element={<CartPage />} />
          <Route path="wishlist" element={<WishlistPage />} />

          {/* Company */}
          <Route path="about" element={<ContentPage slug="about" />} />
          <Route path="careers" element={<ContentPage slug="careers" />} />
          <Route path="become-a-vendor" element={<BecomeVendorPage />} />

          {/* Support */}
          <Route path="help" element={<HelpPage />} />
          <Route path="contact" element={<ContactPage />} />
          <Route path="track-order" element={<TrackOrderPage />} />
          <Route path="shipping" element={<ContentPage slug="shipping" />} />
          <Route path="returns" element={<ContentPage slug="returns" />} />

          {/* Legal */}
          <Route path="privacy" element={<ContentPage slug="privacy" />} />
          <Route path="terms" element={<ContentPage slug="terms" />} />

          {/* Apply to drive for Karta (verified by staff before any access) */}
          <Route path="apply/logistics" element={<ApplyLogisticsPage />} />

          {/* Request a custom piece (signed-in customers) */}
          <Route path="request" element={<RequireAuth><RequestNewPage /></RequireAuth>} />

          {/* Public vendor pages: ratings, reviews, recommendations */}
          <Route path="vendors/:id" element={<VendorProfilePage />} />

          {/* Checkout (signed-in customers) */}
          <Route
            path="checkout"
            element={
              <RequireAuth>
                <CheckoutPage />
              </RequireAuth>
            }
          />
          <Route
            path="checkout/return"
            element={
              <RequireAuth>
                <CheckoutReturnPage />
              </RequireAuth>
            }
          />

          {/* Customer account: guarded once for every child */}
          <Route path="account" element={<Guard />}>
            <Route index element={<AccountHomePage />} />

            <Route path="settings" element={<AccountSettingsPage />} />
            <Route path="security" element={<ChangePasswordPage />} />
            <Route path="orders" element={<AccountOrdersPage />} />
            <Route path="orders/:id" element={<AccountOrderDetailPage />} />

            <Route path="requests" element={<AccountRequestsPage />} />
            <Route path="requests/:id" element={<AccountRequestDetailPage />} />

            <Route path="returns" element={<AccountReturnsPage />} />
            <Route path="returns/new" element={<AccountReturnNewPage />} />
            <Route path="returns/:id" element={<AccountReturnDetailPage />} />

            <Route path="support" element={<AccountSupportPage />} />
            <Route path="support/new" element={<AccountSupportNewPage />} />
            <Route path="support/:id" element={<AccountSupportThreadPage />} />

            {/* Old wishlist URL now lives at /wishlist */}
            <Route
              path="wishlist"
              element={<Navigate to="/wishlist" replace />}
            />

            <Route path="*" element={<Navigate to="/account" replace />} />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Route>

        {/* Vendor portal: own shell, guarded once for every child */}
        <Route
          path="vendor"
          element={
            <RequireAuth roles={['vendor', 'admin']}>
              <VendorLayout />
            </RequireAuth>
          }
        >
          <Route index element={<VendorDashboardPage />} />
          <Route path="onboarding" element={<VendorOnboardingPage />} />
          <Route path="products" element={<VendorProductsPage />} />
          <Route path="products/new" element={<VendorProductFormPage />} />
          <Route path="products/:id" element={<VendorProductFormPage />} />
          <Route path="orders" element={<VendorOrdersPage />} />
          <Route path="orders/:id" element={<VendorOrderDetailPage />} />
          <Route path="payouts" element={<VendorPayoutsPage />} />
          <Route path="reviews" element={<VendorReviewsPage />} />
          <Route path="returns" element={<VendorReturnsPage />} />
          <Route path="support" element={<AccountSupportPage />} />
          <Route path="support/new" element={<AccountSupportNewPage />} />
          <Route path="support/:id" element={<AccountSupportThreadPage />} />
          <Route path="insights" element={<VendorInsightsPage />} />
          <Route path="settings" element={<VendorSettingsPage />} />
          <Route path="*" element={<Navigate to="/vendor" replace />} />
        </Route>

        {/* Admin portal (staff only) */}
        <Route
          path="admin"
          element={
            <RequireAuth roles={['admin']}>
              <AdminLayout />
            </RequireAuth>
          }
        >
          <Route index element={<AdminDashboardPage />} />
          <Route path="vendors" element={<AdminVendorsPage />} />
          <Route path="vendors/:email" element={<AdminVendorDetailPage />} />
          <Route path="listings" element={<AdminListingsPage />} />
          <Route path="deliveries" element={<AdminDeliveriesPage />} />
          <Route path="orders" element={<AdminOrdersPage />} />
          <Route path="payouts" element={<AdminPayoutsPage />} />
          <Route path="reviews" element={<AdminReviewsPage />} />
          <Route path="returns" element={<AdminReturnsPage />} />
          <Route path="support" element={<AdminSupportPage />} />
          <Route path="requests" element={<AdminRequestsPage />} />
          <Route path="staff" element={<AdminStaffPage />} />
          <Route path="drivers/applications" element={<AdminDriverApplicationsPage />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Route>

        {/* Logistics portal */}
        <Route
          path="logistics"
          element={
            <RequireAuth roles={['logistics', 'admin']}>
              <LogisticsLayout />
            </RequireAuth>
          }
        >
          <Route index element={<LogisticsDashboardPage />} />
          <Route path="deliveries" element={<LogisticsDeliveriesPage />} />
          <Route path="deliveries/:id" element={<LogisticsDeliveryDetailPage />} />
          <Route path="*" element={<Navigate to="/logistics" replace />} />
        </Route>

        {/* Authentication */}
        <Route element={<AuthLayout />}>
          <Route path="login" element={<LoginPage />} />
          <Route path="register" element={<RegisterPage />} />
          <Route path="forgot-password" element={<ForgotPasswordPage />} />
        </Route>
      </Routes>
      </Suspense>
    </>
  )
}