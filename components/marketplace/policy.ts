/*
 * R1597 the marketplace's buyer and seller terms, in one place so the product page, /store/terms#marketplace and
 * /sell-terms say the same words. Both are DRAFTS pending legal review; every page that shows them says so.
 */

export const MP_TERMS_DRAFT = "Draft, pending legal review. These terms may change before the marketplace opens.";

export const MP_BUYER_POLICY_VERSION = "2026-12-draft";

export const MP_BUYER_POLICY: { id: string; title: string; text: string }[] = [
  { id: "mp-seller", title: "Who sells it", text: "Products on a seller's page (outlly.com/store/<seller>/...) are made and sold by that seller, who is named on the product page. Outlly runs the marketplace, takes the payment and delivers the PDF." },
  { id: "mp-payment", title: "Payment", text: "Razorpay processes the payment for Outlly. Every purchase is a one-time payment; nothing renews. The price shown at checkout is the total you pay." },
  { id: "mp-delivery", title: "Delivery", text: "Outlly emails the PDF to the address you enter at checkout as soon as the payment is confirmed. No account is needed." },
  { id: "mp-licence", title: "Personal-use licence", text: "Unless the product page says otherwise, the PDF is licensed for your personal use. Redistribution, resale, public uploading or commercial reproduction is not allowed." },
  { id: "mp-refunds", title: "Refunds and help", text: "Write to Outlly support with your order reference, not to the seller. Because the product is downloadable, change-of-mind refunds may be restricted once it has been delivered. This never limits your rights under consumer protection law, and missing or defective files, double charges and payment errors are always fixed or refunded." },
  { id: "mp-removed", title: "Removed products", text: "Outlly reviews every product before it is listed and can remove one after a report. A buyer who already paid keeps access to what they bought unless the law requires otherwise." },
  { id: "mp-privacy", title: "Privacy", text: "Your details are used to verify the payment, deliver the PDF and give support, as described in our Privacy Policy." },
];

/** Must equal the admin setting marketplace.termsVersion (core default "2026-12-draft"); applying checks it. */
export const SELLER_TERMS_VERSION = "2026-12-draft";
export const MP_TERMS_UPDATED = "2026-12-27";

export const SELLER_TERMS: { id: string; title: string; text: string }[] = [
  { id: "supplier", title: "You are the seller", text: "You are the supplier of every product you list and you must own it or hold the rights to sell it. Outlly runs the marketplace: it lists your product, takes the payment through Razorpay and delivers the PDF to the buyer." },
  { id: "payouts", title: "Payouts through Razorpay Route", text: "To sell you need a Razorpay linked account. You agree that Outlly creates it for you with the details you give, and that Razorpay checks them (KYC). A product goes on sale only after Razorpay activates the account. Your share of each sale is transferred to that account by Razorpay and settled to your bank on Razorpay's schedule." },
  { id: "commission", title: "Commission", text: "Outlly keeps a commission on each sale. The current rate, any minimum and who bears the payment gateway fee are shown in your studio before you list a product; a change applies only to sales after it." },
  { id: "hold", title: "Hold period", text: "Your share can be held for a set number of days after a sale, so refunds and disputes can be handled. The current hold period is shown in your studio." },
  { id: "reversals", title: "Refunds, disputes and reversals", text: "If a buyer is refunded or wins a dispute, your share of that sale is reversed from your linked account or set against your future sales." },
  { id: "tax", title: "Tax", text: "Where the law asks a marketplace to collect or deduct tax (for example GST TCS or income-tax TDS), Outlly does so at the rates the admin has set, and shows the amounts on your monthly statement. You are responsible for your own tax registration and filings." },
  { id: "prohibited", title: "What you can't sell", text: "No content you don't have the rights to, nothing illegal, hateful, sexual or harmful, no get-rich-quick or guaranteed-result claims, no malware, and nothing that misleads the buyer about what they get. Every product is reviewed before it is listed and again after you change its file or listing." },
  { id: "takedown", title: "Reports, takedowns and suspension", text: "Outlly can take a product down after a report or a review, and can suspend a seller for repeated or serious breaches. You can appeal a decision from your studio. Buyers who already paid keep their access." },
  { id: "handle", title: "Your handle", text: "Your storefront lives at your Outlly handle. While you have a seller profile the handle can't be changed, so buyer links keep working." },
];
