# Karta launch checklist

Work top to bottom. Each stage should pass before the next one starts.

## Stage 1: accounts (start these first, some take days)

| Account | What for | Notes |
| --- | --- | --- |
| **Domain** | Login only works when the site and API share one main domain | e.g. `www.yourdomain.com` (site) and `api.yourdomain.com` (API) |
| **Paystack** | Taking payments | Test keys work at once. Live keys need Paystack to verify your business |
| **Termii** | SMS codes (phone verification, delivery code) | Register a Sender ID, which can take days |
| **Resend** | Email codes (email verification, password reset) | Add your domain and the DNS records it shows |
| **Cloudinary** | Product, request, return and delivery photos | Free tier is enough to start |

## Stage 2: the API online (staging, with test money)

Follow `backend/DEPLOY.md`. Staging mode accepts a Paystack **test** key and prints verification codes in the host's log.
Done when `https://api.yourdomain.com/api/health` shows `{"status":"ok"}`.

On Vercel add `VITE_API_URL=https://api.yourdomain.com/api` and `VITE_PAYMENT_PROVIDER=paystack`, then redeploy.

## Stage 3: walk through the whole marketplace once (staging)

Use throwaway accounts. Read verification codes from the Railway log while in staging. Paystack lists its test cards in its
documentation (Developers, then Test Payments).

1. Sign in as the admin you created, then delete the three `BOOTSTRAP_ADMIN_*` variables.
2. Register a **vendor**, verify email and phone, fill in the onboarding, submit. As admin, approve the vendor.
3. As the vendor, add a product with photos and submit it. As admin, approve the listing. It appears in the shop.
4. Register a **customer**, verify the phone, add the product to the cart and pay with a Paystack **test** card.
5. As the vendor, see the order and move it: confirm, packing, ready for pickup.
6. As admin, open **Deliveries**, assign a driver (create one under **Drivers** first, or approve a driver application).
7. As the driver, collect, move on, mark "out for delivery". Read the customer's code from the log, then complete the delivery.
8. As the customer, leave a review. Ask for a return, and as vendor and admin take it through to a refund.
9. As admin, open **Vendor payouts**. Delivered orders become payable 7 days later; create a payout and record a transfer reference.
10. Try the things that should fail: another customer opening your order link, a vendor opening a customer's chat, a driver
    entering a wrong delivery code. Each should be refused.

## Stage 4: business decisions to confirm (the numbers are in code, easy to change)

- Commission: **10%** of the item price (`backend/src/modules/marketplace/policy.ts`).
- Delivery fees by state (`backend/src/modules/orders/delivery.ts`) and the assembly fee (**₦15,000 per unit**, kept by Karta).
- Payouts: paid **7 days** after delivery, by hand, in weekly batches.
- Returns: **7 days** after delivery. The delivery fee is refunded only when it is the vendor's fault and the whole order is returned.
- Review the Terms, Privacy and Returns pages with a professional before launch (Nigerian data-protection rules apply to customer data).

## Stage 5: go live

1. Paystack verified, and live keys issued. Termii Sender ID approved. Resend domain verified.
2. On the API host: remove `STAGING`, set `NOTIFIER=live` with the Termii, Resend and Cloudinary settings, and the live `PAYSTACK_SECRET_KEY`.
   Change `JWT_SECRET` to a **new** random value (every earlier key was shared in chat or a log, so replace it all).
3. In Paystack **live** mode, add the webhook URL `https://api.yourdomain.com/api/payments/webhook/paystack`.
4. Make one small real purchase yourself and confirm the money and the order both appear.

## Backups

Everything lives in one database file. Run `npm run backup` inside `backend` to make a consistent copy, then **move the file
off the server** (a backup on the same disk is lost with it). Also turn on your host's volume backups if it offers them. Do this
before launch and on a schedule after.

## Known gaps (not built yet)

- **Document storage:** vendor and driver ID documents are recorded by file name only. Real identity checks need private file storage.
- **Order and delivery notifications:** customers aren't emailed or texted about order progress, and vendors aren't alerted about
  new orders (they see them in their dashboard). Only verification, reset and delivery codes are sent.
- **Vendor payouts are manual,** not automatic bank transfers.
- **One server, one database file:** fine for launch; plan a move to a hosted database as volume grows.
