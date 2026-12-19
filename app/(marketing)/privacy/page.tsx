import type { Metadata } from "next";
import { ogImage, ogImagePath } from "@/lib/marketing/meta";
import { PageHead, Prose, Shell } from "@/components/marketing/bits";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Outlly stores, what each connected platform lets us do, who processes your data, and how to get it deleted.",
  alternates: { canonical: "/privacy" },
  // R1367: with a share picture (/og/<page>.png) and a large card, so a pasted link is never a bare URL.
  openGraph: { type: "website", siteName: "Outlly", title: "Privacy · Outlly", description: "What Outlly stores, why, and how to remove it.", url: "/privacy", images: [ogImage("/privacy")] },
  twitter: { card: "summary_large_image", title: "Privacy · Outlly", description: "What Outlly stores, why, and how to remove it.", images: [ogImagePath("/privacy")] },
};

const ext = { target: "_blank", rel: "noopener noreferrer" } as const;

/** One entry per platform Outlly connects to: what we ask for, in plain words, and where to revoke it. */
const PLATFORMS: { name: string; api: string; asks: string[]; uses: string; policy: { label: string; href: string }[] }[] = [
  {
    name: "Instagram",
    api: "Instagram API with Instagram Login (Meta)",
    asks: ["Your professional account’s basic profile (username, name, profile picture)", "Publishing Reels to that account", "Reading and replying to comments on your posts", "Reading and answering direct messages sent to that account"],
    uses: "We publish the Reels you schedule, show their status and numbers, and bring comments and direct messages into your Inbox. You can answer a message for 24 hours after the person last wrote, as Meta requires. Instagram fetches the video from a private link that expires.",
    policy: [{ label: "Instagram Terms of Use", href: "https://help.instagram.com/581066165581870" }, { label: "Meta Privacy Policy", href: "https://www.facebook.com/privacy/policy" }],
  },
  {
    name: "YouTube",
    api: "YouTube Data API v3 and YouTube Analytics API (Google)",
    asks: ["Uploading videos to your channel", "Reading your channel and video details", "Reading and replying to comments", "Reading your channel analytics (views, watch time, subscribers)", "If you sign in with Google: your name, email address and profile picture"],
    uses: "We upload the Shorts you schedule, check their processing status, show your channel and video numbers, and bring comments into your Inbox.",
    policy: [{ label: "YouTube Terms of Service", href: "https://www.youtube.com/t/terms" }, { label: "Google Privacy Policy", href: "https://policies.google.com/privacy" }],
  },
  {
    name: "X",
    api: "X API v2",
    asks: ["Reading your profile and posts", "Posting and uploading media for you", "Staying connected without signing in again (offline access)"],
    uses: "We publish the posts you schedule, show their numbers, and bring replies into your Inbox.",
    policy: [{ label: "X Terms of Service", href: "https://x.com/tos" }, { label: "X Privacy Policy", href: "https://x.com/privacy" }],
  },
  {
    name: "TikTok",
    api: "TikTok Login Kit and Content Posting API",
    asks: ["Your basic profile (display name, avatar, profile details)", "Uploading videos and publishing them to your account"],
    uses: "We send the videos you schedule to TikTok with the privacy setting you choose. Until TikTok approves our app, posts can only be published privately.",
    policy: [{ label: "TikTok Terms of Service", href: "https://www.tiktok.com/legal/page/global/terms-of-service/en" }, { label: "TikTok Privacy Policy", href: "https://www.tiktok.com/legal/page/global/privacy-policy/en" }],
  },
  {
    name: "Threads",
    api: "Threads API (Meta)",
    asks: ["Your basic Threads profile", "Publishing posts to Threads", "Reading and replying to replies on your threads"],
    uses: "We publish the posts you schedule and show their status. Threads fetches the video from a private link that expires.",
    policy: [{ label: "Meta Privacy Policy", href: "https://www.facebook.com/privacy/policy" }],
  },
  {
    name: "Facebook",
    api: "Facebook Pages API (Meta)",
    asks: ["The list of Pages you manage", "Reading engagement on those Pages", "Publishing posts and videos to a Page", "Reading and answering Messenger messages sent to that Page, and subscribing the Page to message notifications"],
    uses: "We publish Reels to the first Page you manage and show their status, and bring the Page’s Messenger conversations into your Inbox so you can answer them within Meta’s 24-hour window. Facebook fetches the video from a private link that expires.",
    policy: [{ label: "Meta Terms", href: "https://www.facebook.com/terms.php" }, { label: "Meta Privacy Policy", href: "https://www.facebook.com/privacy/policy" }],
  },
  {
    name: "LinkedIn",
    api: "Sign In with LinkedIn using OpenID Connect and Share on LinkedIn",
    asks: ["Your name, profile picture and email address", "Posting to your LinkedIn profile"],
    uses: "We publish the posts you schedule to your own profile and show their status.",
    policy: [{ label: "LinkedIn User Agreement", href: "https://www.linkedin.com/legal/user-agreement" }, { label: "LinkedIn Privacy Policy", href: "https://www.linkedin.com/legal/privacy-policy" }],
  },
];

export default function PrivacyPage() {
  return (
    <section className="py-16 sm:py-24">
      <Shell>
        <PageHead
          title="Privacy"
          updated="19 December 2026"
          lead="How Outlly uses your data on the web and in the Android app, and what happens when you connect a social account."
        />

        <Prose>
          <h2>The short version</h2>
          <ul>
            <li>We only post when you tell us to: publishing now, or a schedule you set.</li>
            <li>Platform access tokens are encrypted, never shown to your browser, and deleted when you disconnect.</li>
            <li>We do not sell your data, show ads, or use your videos, captions, comments or numbers to train AI models.</li>
            <li>You can disconnect any platform at any time, and delete your whole account yourself from Settings.</li>
          </ul>

          <h2>What we store</h2>
          <ul>
            <li><strong>Your account:</strong> name, email address, time zone, your avatar choice, and either a hashed password or the identity Google returns when you sign in with Google. We also note which days you were active, so streaks, weekly reports and support work.</li>
            <li><strong>WhatsApp sign-in:</strong> if you choose to use it, we send your phone number to WhatsApp (Meta) to deliver a one-time code. We keep your verified number with your account if you link it. You can use email or another available sign-in method instead.</li>
            <li><strong>Media you upload:</strong> the video file, a poster frame, and technical details such as duration, resolution and aspect ratio. If you ask for captions from speech, the transcript is stored with the post.</li>
            <li><strong>The posts you create:</strong> captions, hooks, titles, hashtags, schedules, approval requests, and the status each platform reported back.</li>
            <li><strong>Connected accounts:</strong> the access and refresh tokens each platform issues (encrypted with AES-256-GCM), when they expire, and the account ID, username, display name and avatar the platform returns.</li>
            <li><strong>Numbers and comments from your accounts:</strong> views, likes, comments, followers and similar figures for your posts, and the comments in your Inbox. Live figures are cached for about a minute and a half; per-post history is kept so your analytics can show trends.</li>
            <li><strong>Billing:</strong> your plan, payment amounts, status and the gateway reference, and invoices with your name and email. Card and bank details go straight to the payment provider. We never see or store them. If you pay by UPI through YOUPI, we send it only the amount and an order number, never your name, email or phone.</li>
            <li><strong>Teams:</strong> if you invite people to your studio, their email address, name and role.</li>
            <li><strong>Support:</strong> what you write to Pip, our support assistant, and Pip’s replies, when you are signed in, and any ticket you open, including the conversation that led to it, so a person can pick it up. Resolving or ending a Pip conversation closes it; the conversation stays readable under Help centre for 90 days and is never emailed.</li>
            <li><strong>Operational logs:</strong> publish attempts, errors, timings and the emails we sent you, so a failed post or a missing email can be explained.</li>
          </ul>

          <h2>What each platform lets us do</h2>
          <p>
            You connect each platform yourself through its own sign-in screen. We never see your password for any of them, and we only ask
            for what the features below need. Access to Threads and Facebook Pages may depend on your account and Meta approval. TikTok is not open for public publishing while approval is pending. Only the owner of a studio can connect or disconnect accounts; teammates cannot.
          </p>
          {PLATFORMS.map((p) => (
            <div key={p.name}>
              <h3>{p.name}</h3>
              <p className="!mb-2">Through the {p.api}, we ask permission for:</p>
              <ul>
                {p.asks.map((a) => <li key={a}>{a}</li>)}
              </ul>
              <p>
                {p.uses} {p.name.endsWith("s") ? `${p.name}’` : `${p.name}’s`} own terms apply to what you publish there:{" "}
                {p.policy.map((l, i) => (
                  <span key={l.href}>
                    {i > 0 && " and "}
                    <a href={l.href} {...ext}>{l.label}</a>
                  </span>
                ))}
                .
              </p>
            </div>
          ))}
          <p>
            Once a post is live on a platform, that platform holds its own copy under its own terms. Deleting a post in Outlly does not delete
            it there.
          </p>

          <h3>Google user data</h3>
          <p>
            Outlly’s use and transfer of information received from Google APIs to any other app will adhere to the{" "}
            <a href="https://developers.google.com/terms/api-services-user-data-policy" {...ext}>Google API Services User Data Policy</a>, including
            the Limited Use requirements. We use YouTube and Google sign-in data only to provide the features you see in Outlly. We do not
            sell it, use it for advertising, let people read it except where you ask for support or the law requires it, or use it to train
            AI models. You can remove Outlly’s access at any time from your{" "}
            <a href="https://myaccount.google.com/permissions" {...ext}>Google Account permissions</a>.
          </p>

          <h2>Where uploads live</h2>
          <p>
            Uploaded files go to private object storage tied to your account. Nothing is publicly listed. Playback inside Outlly, and the copy
            Instagram, Threads or Facebook fetch when they publish, use signed links that expire after a short time. When you delete a media
            item it moves to Trash, and the stored file is deleted 30 days later, or at once if you delete it for good. The original video of a
            post that is live on every platform you sent it to moves to Trash 7 days after that, unless you turn on Keep original videos after
            posting in Settings, Storage. Only the original goes: the post, its captions, numbers and thumbnail stay.
          </p>

          <h2>AI features</h2>
          <p>Outlly uses NVIDIA for its AI writing features, with Google Gemini as a backup when NVIDIA is slow or unavailable. Captions from speech are transcribed by Groq, with Gemini as the backup. Here is exactly what is sent, and only when you use that feature:</p>
          <ul>
            <li><strong>Captions, hooks, titles and hashtags:</strong> the text you write describing your video.</li>
            <li><strong>Captions from speech:</strong> the audio track of your video, converted to a small sound file, sent to Groq (or to Google if Groq cannot answer). The video picture is not sent. If we switch on our own speech-recognition server (FunASR), the sound file goes there instead.</li>
            <li><strong>A caption written from your video:</strong> a handful of still frames from the video and, if its captions were already read, what is said in it.</li>
            <li><strong>A caption written from your photos:</strong> the photos of that post, so it can describe them and read any words in them.</li>
            <li><strong>Clip highlights:</strong> the subtitle text of your video, so it can suggest the moments worth their own clip.</li>
            <li><strong>Reply suggestions:</strong> the comment or direct message you are replying to, and the sender’s display name.</li>
            <li><strong>Insights on your analytics:</strong> your account and post numbers.</li>
            <li><strong>Pip, the support assistant:</strong> your question and the last few messages of the chat.</li>
          </ul>
          <p>
            AI suggestions are drafts. Nothing generated is published until you choose to publish it. Our team also uses Gemini, without training any model on it, on anonymised,
            aggregated product numbers (no names or email addresses) to understand how Outlly is used.
          </p>

          <h2>Who processes your data for us</h2>
          <ul>
            <li><strong>Render:</strong> hosts the website and the servers the Android app talks to.</li>
            <li><strong>Supabase:</strong> our database, sign-in and file storage.</li>
            <li><strong>Cloudflare (R2):</strong> may store your uploaded videos and thumbnails instead of, or as a copy of, Supabase storage.</li>
            <li><strong>Upstash:</strong> when enabled, shared rate-limit counters that stop abuse. They are keyed by a scrambled form of your IP address, never the address itself, and expire within minutes.</li>
            <li><strong>Resend:</strong> sends account, publishing, invoice and support emails.</li>
            <li><strong>Dodo Payments, Stripe, Razorpay or PayPal:</strong> takes payments, depending on which one checkout uses. Dodo Payments is the merchant of record for the payments it takes, so it also issues their tax invoice.</li>
            <li><strong>YOUPI (UPI payments):</strong> a payment gateway we run on our own server. It confirms a UPI payment by matching it with our bank&rsquo;s payment alert, so it sees the amount, time, UPI reference and any payer name or UPI ID the alert shows.</li>
            <li><strong>NVIDIA (NIM API):</strong> the AI writing features above (captions, hooks, titles, hashtags, clip highlights, reply suggestions, insights and Pip). Based in the US.</li>
            <li><strong>Groq:</strong> turns the sound of your video into caption text. Based in the US.</li>
            <li><strong>Google (Gemini API):</strong> a backup for the AI features above, only for the requests it answers.</li>
            <li><strong>Google (Firebase):</strong> Crashlytics helps diagnose Android crashes, and Firebase Cloud Messaging delivers Android push notifications (see below).</li>
            <li><strong>Meta (WhatsApp):</strong> delivers one-time codes when you choose WhatsApp sign-in or verification.</li>
            <li><strong>PostHog:</strong> web product analytics, only if you allow analytics cookies (see <a href="#analytics">Product analytics</a>). Stored in the US.</li>
            <li><strong>The social platforms you connect:</strong> as described above.</li>
          </ul>
          <p>Each one only receives what it needs to do that job. Some are outside India, so your data may be processed in other countries under their safeguards.</p>

          <h2 id="android">Android app</h2>
          <ul>
            <li><strong>Crash reports:</strong> we use Google Firebase Crashlytics and our own crash reporting to fix crashes. Reports can contain an installation identifier, your device model, Android and app versions, the screen you were on, and technical error details such as the exception and stack trace. Reports sent to Outlly while signed in are linked to your account. We delete our server’s crash reports after 90 days. To stop sending crash reports, open Settings → Data &amp; Privacy and turn off Send crash reports.</li>
            <li><strong>Push notifications:</strong> Outlly stores the Firebase Cloud Messaging registration token for your signed-in device to route notifications, such as publishing updates. Firebase uses an installation identifier to provide its services. You can turn off push notifications in Settings → Notifications or in Android’s app notification settings.</li>
            <li><strong>Your content:</strong> the same rules above apply when you pick photos or videos, ask for captions from speech, use Inbox, or contact support on Android. PostHog is used on the web, not in the native app.</li>
          </ul>
          <p>See <a href="https://firebase.google.com/support/privacy" {...ext}>Firebase privacy and security</a> for how Google handles data from Crashlytics and Cloud Messaging.</p>

          <h2>Cookies and browser storage</h2>
          <ul>
            <li><strong>Sign-in</strong> (<code>studio_session</code>): keeps you signed in.</li>
            <li><strong>Workspace</strong> (<code>ol_ws</code>): remembers which studio you are working in if you belong to a team.</li>
            <li><strong>Connecting a platform:</strong> a short-lived, encrypted cookie that protects the sign-in round trip. It expires after 10 minutes.</li>
            <li><strong>Preferences:</strong> practice mode (<code>studio_sim</code>), theme, language and your cookie choice (<code>outly-consent</code>).</li>
            <li><strong>Referrals</strong> (<code>ol_ref</code>): if a friend invited you, so they can get their free month when you join a paid plan.</li>
            <li><strong>Device id</strong> (<code>oly_did</code>): a random number this browser keeps for 2 years, also copied to its local storage. It is strictly necessary for fraud prevention: it lets us offer the free trial and the first-time price once per person. It is not used for advertising or tracking across sites.</li>
            <li><strong>Analytics</strong> (only if you allow it): PostHog keeps a random visitor id in a cookie and in local storage (names starting <code>ph_</code>), so visits from the same browser count once.</li>
            <li><strong>Pip chat:</strong> this tab keeps a copy of the open chat so it survives a reload, and clears it when the tab closes. A signed-in chat is also stored on our side, as described above.</li>
          </ul>
          <p>
            There is no advertising or cross-site tracking. The cookie banner lets you allow or refuse analytics and marketing cookies.
            Analytics (PostHog, below) only loads after you allow it. We do not run any marketing cookies today; if we add them, they will
            only load after you allow them.
          </p>

          <h2 id="analytics">Product analytics (PostHog)</h2>
          <p>
            If you allow analytics cookies, we use PostHog, Inc. to see how Outlly is used, so we can fix what&rsquo;s confusing. Nothing
            loads until you say yes, and it stays off if your browser sends Do Not Track.
          </p>
          <ul>
            {/* components/analytics/PostHogProvider.tsx (consent + DNT gate, autocapture on, session recording off, admin pages dropped) and PostHogIdentify.tsx (id, plan, signup date) */}
            <li><strong>What:</strong> pages viewed, buttons and links clicked (with their label), the page that sent you here, your device and browser type, and key steps such as signing up, starting a trial, uploading or scheduling a post. When you are signed in, these are linked to an internal account id, your plan and your signup date, never your name, email or phone number. We do not record your screen or what you type, and the admin area is never tracked.</li>
            <li><strong>Your IP address:</strong> PostHog is set to discard it from every event it receives, so it is not stored with your activity.</li>
            <li><strong>Where and how long:</strong> in PostHog&rsquo;s US region, for PostHog&rsquo;s default retention period for our plan.</li>
            <li><strong>Your choice:</strong> you can withdraw at any time from Cookie settings in the footer, and tracking stops at once on that device. We never sell this data.</li>
          </ul>

          <h2 id="trials-and-offers">Preventing repeat trials and offers</h2>
          <p>
            The 7-day free trial and the first-time subscriber price are meant for one person, once. To keep them fair, we keep a small set
            of one-way hashes. A hash is a scrambled code made with a secret key: it lets us recognise the same value again, but nobody,
            including us, can turn it back into the original.
          </p>
          <ul>
            <li><strong>What:</strong> a hash of your IP address and of its network (the first part of the address), a hash of the device id cookie above, a hash of your browser type and operating system (not its version), and hashes of your normalised email address, your verified WhatsApp number and the payment method you used (for UPI the UPI ID; for cards the card network, last four digits, issuer and expiry, or the fingerprint the payment provider gives us). Your raw IP address is never stored for this. We do not use fingerprinting scripts or probe your fonts or screen.</li>
            <li><strong>When:</strong> when you sign up, start a trial and pay.</li>
            <li><strong>Why:</strong> only to stop the same person taking the trial or the first-time price again. An IP address on its own never decides anything: many people share one network.</li>
            <li><strong>How long:</strong> the IP, network, device and browser hashes are deleted after 90 days. The hashes that record that a trial or a first-time price was used are kept after you delete your account, only as one-way hashes with their dates and no link to any account, for fraud prevention.</li>
            <li><strong>If we get it wrong:</strong> if your trial or first-time price is refused, Billing shows an Ask for a review link. A person reads every request and can restore the offer. You can also write to us through the <a href="/contact">contact page</a>.</li>
          </ul>

          <h2>Direct messages</h2>
          <p>
            When you connect Instagram or a Facebook Page with messaging permission, Meta sends Outlly the direct messages people write to that account, and the replies you send, so they appear in your Inbox. We store the text encrypted, together with the sender&rsquo;s display name, username, profile picture link and the time. Photos and videos stay with Meta: we keep only the link Meta gives us. Messages are used only to show your conversations and send your replies. They are never used for advertising, never sold, and never used to train AI. Only you and the teammates you invite to your workspace can read them; editors can read but not reply.
          </p>
          <p>
            Our scheduled cleanup removes messages older than 180 days. Disconnecting an account or removing Outlly in Meta’s settings stops access but does not immediately erase the copies already in Outlly. Deleting your Outlly account removes those copies. Meta&rsquo;s data deletion request removes the matching connection and its messages and gives you a confirmation code.
          </p>

          <h2 id="data-deletion">Disconnecting and deleting your data</h2>
          <ul>
            <li><strong>Disconnect a platform:</strong> open Accounts and choose Disconnect. The stored tokens for that connected account are removed. Its existing messages are kept under the retention policy above. You can also remove Outlly from the platform’s own settings (connected apps or business integrations), which stops access from their side too.</li>
            <li><strong>Delete media or posts:</strong> from the content library, at any time.</li>
            <li><strong>Delete your account:</strong> open Settings, then Your data, and choose Delete account. Your account, media, posts, connected accounts, comments, analytics and payment records are deleted straight away. Invoices are the one exception (see below). Without the app, or after uninstalling it, use <a href="/delete-account">outlly.com/delete-account</a>: sign in there and confirm. You can also ask from the Pip chat or the <a href="/contact">contact page</a> using your account email.</li>
            <li><strong>Take a copy:</strong> Settings, Your data, Download my data gives you a readable PDF with your profile, posts, schedule, library details, direct messages and invoices, or the same data as a JSON file to move to another service. Passwords and access tokens are never included.</li>
          </ul>
          <p>
            Invoices stay on your Billing page for as long as you have an account. If you delete it, each invoice is kept until 8 years after the date it was issued, because Indian tax law requires it, and is then deleted automatically. A kept invoice holds only what was printed on it: the invoice number, date, plan, amount, tax and the name and email it was made out to. It is no longer linked to any account. Saved drafts stay until you delete them. An upload no draft or post uses moves to Trash after 3 days and is
            deleted for good 30 days later. Email logs and Pip conversations are deleted after 90 days (a Pip conversation counts from its last message), post metric history after 2 years and sign-in codes after one day. Source files your drafts and unpublished posts use stay for as long as your account exists. The original video of a post that is live everywhere moves to Trash 7 days later and is deleted 30 days after that, unless you keep it; the post, its captions, numbers and thumbnail stay.
          </p>

          <h2>Your rights</h2>
          <p>
            You can ask for a copy of your data, ask us to correct or delete it, or withdraw a permission you gave, under India’s Digital
            Personal Data Protection Act and, where it applies to you, the GDPR. Ask through the <a href="/contact">contact page</a> and we
            reply within 30 days. If you are not happy with our answer, you can complain to your data protection authority.
          </p>

          <h2>Security</h2>
          <p>
            Connections use HTTPS. Platform tokens are encrypted at rest and never reach the browser. Every request that changes something is
            checked to come from Outlly itself, and teammates only get the access their role allows.
          </p>

          <h2>Children</h2>
          <p>Outlly is not for anyone under 18, and we do not knowingly collect data from children.</p>

          <h2>Changes</h2>
          <p>
            If we start storing something new, ask a platform for a new permission, or send data somewhere new, this page is updated and the
            date at the top moves. Material changes are also announced in the app.
          </p>

          <h2>Asking us something</h2>
          <p>
            Questions about any of this, including a deletion request, go through the <a href="/contact">contact page</a> or Pip, the chat in
            the corner.
          </p>
        </Prose>
      </Shell>
    </section>
  );
}
