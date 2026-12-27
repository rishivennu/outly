# Digital Products Store (R1594)

Outlly sells its own PDFs (guides, e-books, templates, playbooks) at `/store` and `/store/<slug>`. Buyers pay once
through Dodo Payments without an Outlly account, and the PDF is delivered by email and on the confirmation page only
after the backend has verified the payment with Dodo. The store is separate from subscriptions: a store purchase never
creates a `Payment`, `Subscription` or plan change, and the subscription webhook ignores store payments.

The store ships switched off (`store.enabled = false`). While it is off, `/store` pages return 404 and nothing is
listed in the sitemap.

## Turning it on

1. **Dodo approval for digital goods.** Dodo reviews e-books and downloadable products before they can be sold live.
   Send the product type and a sample page link to compliance@dodopayments.com and wait for approval before step 6.
2. **Admin > Store > Store settings.**
   - Set the **Support email** (shown in emails, on the confirmation page and in the terms).
   - Paste the **Test API key** (Dodo dashboard, Test mode > Developer > API keys) and press **Test the key**.
   - Press **Connect webhook** on the test card. This registers the store webhook address on Dodo and stores its
     signing secret. You never copy a secret by hand.
   - Leave the mode on **Test mode** and turn **Store is on**.
3. **Create a product.** Admin > Store > New product. Upload the PDF (checked, page-counted, stored privately), a cover,
   and up to 10 sample pages. **Generate with AI** fills the page copy from the PDF text only; edit it, then fix
   everything listed under **Before it can be published** and publish.
4. **Test purchase.** Open the product page, buy with a Dodo test card, and check: the confirmation page waits, then
   shows the download; the delivery email arrives with the PDF attached (or a link if the file is over 8 MB); the order
   shows as Paid in Admin > Store > Orders. Refund it from the order and check access ends.
5. **Live.** Live mode uses the Dodo API key already saved for subscriptions (Admin > Payments), so it is the same Dodo
   account. On the live card press **Connect webhook**, then switch to **Live mode (real payments)**. Each product's
   live Dodo product is created and checked on its next publish or first checkout; re-publishing every product once
   surfaces any Dodo error before a buyer sees it.
6. After the first real sale, check the order, the email and one download before announcing the store.

Only super and finance admins can change payment settings or refund. Every product change, publish, refund and new
link is written to the audit log.

## How a purchase works

```
Buy Now -> /api/store/checkout -> pending order + terms acceptance -> Dodo checkout session -> buyer pays on Dodo
        -> Dodo webhook (/api/store/webhooks/dodo) -> signature + event checks -> payment read back from Dodo
        -> order Paid + payment + entitlement in one transaction -> delivery email -> confirmation page shows Download
```

- **Price comes from the server.** The browser sends the price it showed only as a check. If the product's price
  changed, checkout answers `409 PRICE_CHANGED` with the real price and the buyer confirms again. The order keeps the
  amount, currency, Dodo product and file version it was created with.
- **Taxes.** Prices are tax inclusive (Dodo `tax_inclusive: true`, tax category `e_book`); the summary says so before
  payment and the receipt shows the tax Dodo collected.
- **Email.** Checkout sends Dodo the buyer's email with editing turned off, and the delivery goes to the email on the
  verified Dodo payment.
- **Metadata.** Each checkout carries `storeOrderId`, `storeOrderRef` and `productVersionId`. Store payments carry no
  `paymentId` metadata, which is how the subscription webhook knows to ignore them.

## Verification (nothing unlocks on the redirect)

The return from Dodo only opens the confirmation page, which polls the order. An order becomes Paid only when:

1. The webhook signature (Standard Webhooks, HMAC-SHA256 over `id.timestamp.raw body`) matches the live or test
   secret, and the timestamp is within 5 minutes.
2. The event id has not been processed before (`payment_webhook_events`, unique per provider and event id).
3. The payment, **read back from the Dodo API** rather than taken from the webhook body, is `succeeded`, belongs to
   this store mode, has `metadata.storeOrderId` equal to the order, and has exactly one cart line with the order's
   Dodo product, currency and amount.
4. Merchant and environment: the signing secret belongs to this account's store endpoint in one mode, and the payment
   is read back with this account's API key for that mode, so a payment from another Dodo account or the other mode
   is not found. The order's own mode must match the mode the event was signed for.

A mismatch leaves the order pending, writes the reason on the order and alerts the admins. Two copies of the same
payment arriving together still produce one payment row and one entitlement (unique payment id + transaction).

If a webhook is late or lost, the confirmation page and the cron sweep ask Dodo for the checkout session's payment and
run the same checks (`verifiedVia = reconcile`).

| Event | Result |
| --- | --- |
| `payment.succeeded` | Paid, access created, email queued |
| `payment.processing` | No change; the page keeps waiting |
| `payment.failed` / `payment.cancelled` | Failed or cancelled, nothing delivered |
| `refund.succeeded` (full) | Refunded, access revoked, links stop working |
| `refund.succeeded` (partial) | Recorded, access kept |
| `dispute.opened` | Access suspended (`dispute.challenged` keeps it suspended) |
| `dispute.won` / `dispute.cancelled` | Access restored |
| `dispute.lost` / `dispute.accepted` / `dispute.expired` | Access revoked |

## Delivery and downloads

- The email (Resend) is "Your purchase is ready! Download <product>", with the amount, order reference, support line
  and a **Download Your PDF** button. Files up to 8 MB are attached; larger files go as the link only.
- Failed sends retry with backoff from the cron sweep; each attempt is in `email_deliveries`.
- The paid PDF lives in the private bucket `store-files` under a random key. Covers and sample pages live in the public
  bucket `store-media`. Nothing public points at the paid file.
- Every download checks the order or access token, then sends the browser to a storage link that lasts 120 seconds.
  A purchase allows 10 downloads per 24 hours. Every attempt is logged in `digital_product_downloads`.
- The emailed link works for 30 days, the confirmation page for 7. A buyer who lost the email uses **Find my purchase**
  (`/store/recover`), which emails fresh links only to the address that paid and gives the same answer either way.
  Admins can resend or issue a new link (older links stop working) from the order.
- A product that is unpublished or archived after a sale stays downloadable for its buyers.

## Limits

| What | Limit |
| --- | --- |
| Paid PDF | 25 MB, real PDF, not encrypted, no JavaScript, launch actions or embedded files |
| Cover | 5 MB image |
| Sample page image | 3 MB, up to 10 samples |
| Checkout | 6 per 10 minutes per email, 10 per minute per IP |
| Resend from the confirmation page | 3 per hour per order |
| Recovery | 5 per 10 minutes per IP |

There is no antivirus engine on the server. PDFs are parsed and refused if they hold active content (JavaScript,
launch or submit actions, embedded files, XFA, RichMedia).

## Edge cases

| Case | Handling |
| --- | --- |
| Webhook late or never arrives | Confirmation page and cron sweep reconcile with Dodo |
| Duplicate webhook | Event id is unique; payment id is unique; the second is a no-op |
| Two purchases at once | Separate orders; each needs its own verified payment |
| Price changed mid-checkout | `PRICE_CHANGED`; the order keeps its original amount |
| Buyer closed the browser | The webhook still delivers by email; recovery page resends |
| Repeat purchase | Allowed, each is its own order and entitlement |
| Wrong or mistyped email | Admin issues a new link to a corrected address (audited) |
| Email provider down or rate limited | Retries with backoff; the confirmation page still downloads |
| Expired or used-up link | Download sends the buyer back to the page with the reason |
| Storage down | "Briefly unavailable" for the buyer; the attempt is logged, not counted |
| File missing or unreadable | The buyer is told the team will email; admins are alerted |
| Product unpublished after purchase | Buyers keep access |
| Refund or chargeback | See the event table above |

## Data

Tables: `digital_products`, `digital_product_versions`, `digital_product_previews`, `digital_product_orders`,
`digital_product_payments`, `digital_product_entitlements`, `digital_product_downloads`,
`digital_product_email_deliveries`, `payment_webhook_events`, `product_policy_versions`,
`product_terms_acceptances`. Each order stores the accepted policy version and time. No card data is stored or shown;
the CSV export holds only order, amount, tax, status, delivery and payment id.

## Code

- `lib/store/` core rules (client-safe), products, orders, Dodo calls, storage, PDF checks, AI draft, SEO.
- `app/api/store/` public checkout, order status, resend, receipt, download, recover and the Dodo webhook.
- `app/api/admin/store/` products, files, previews, AI draft, orders, metrics and settings.
- `app/(marketing)/store/` the store, product pages, terms, recovery, confirmation and access pages.
- Tests: `tests/round-1594-store-rules.test.ts`, `tests/round-1594-store-flow.test.ts` (end to end with Dodo faked at
  the HTTP level and an in-memory file store).

## Creator marketplace (Part 2, R1597)

Sellers are Outlly users with a SellerProfile; their products are DigitalProduct rows with `sellerId` set, an internal
slug `s-<hex>` and a public slug on MarketplaceListing. Money moves through Razorpay Route (lib/marketplace/*), never Dodo.

**Switches** (Admin > Marketplace > Settings, super admins only): storefronts, seller sign-up, checkout, transfers,
test/live mode. Every switch ships off and the mode ships as test. Pages read `marketplaceState().gate`, never raw
flags. Live checkout is refused unless transfers are on (400 LIVE_NEEDS_TRANSFERS) and Route passed a check with the current keys.

**Route eligibility**: nothing goes live until Razorpay enables Route on Outlly's account. Under RBI's Payment
Aggregator rules that needs the turnover or export threshold (or a self-declaration), a payer-payee transparency
declaration and Razorpay's review, and Razorpay must confirm that third-party digital goods are allowed.

**Public**: /store/<handle> (storefront), /store/<handle>/<slug> (product, buy box, seller details, report form),
/store/terms#marketplace (buyer policy, draft), /sell-terms (seller terms, draft). All 404 while their gate is off;
a suspended, rejected or closed seller has no public pages. Approved listings go in the sitemap only while storefronts are on.

**Studio** (/sell): apply, payouts (Razorpay onboarding status), products (edit, upload, send for review), orders,
earnings ("earned", never "paid"; transfer state via core.payoutLabel), statements.

**Moderation**: draft -> in review -> approved | rejected; approved/in review -> taken down -> restored. Any edit or new
file on an approved product sends it back to review and off sale. Takedown stops sales only; buyers keep access.
Public reports (abuse, copyright) and seller appeals are decided in Admin > Marketplace > Reports; actioned copyright
reports count as strikes on the sellers page.

**Roles** (mpPerms): view super/finance/marketing; moderate super/marketing; money (refunds, transfer holds,
statements) super/finance; seller status super; settings super. Each action writes one AuditLog row.

**Handle lock**: while a SellerProfile exists the user's handle (shop address) can't change (409 HANDLE_LOCKED).

**Terms**: seller terms and the buyer policy carry a draft note until a lawyer and the CA sign off; tax rates in
Settings are admin-set placeholders that await the CA's confirmation; checkout stays off until the CA confirms them.
