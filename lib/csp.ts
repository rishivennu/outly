/**
 * Content Security Policy (1033: enforced). Scripts run only if they carry this request's nonce, or were
 * loaded by one that does ('strict-dynamic': Next's chunks, Razorpay's checkout). An injected <script> or
 * inline handler has no nonce, so it doesn't run. 'unsafe-inline' and https: are only fallbacks for
 * browsers too old for nonces; every current browser ignores them once a nonce is present.
 * Edge-safe: no Node imports, middleware builds it on every page request.
 */
export const CSP_REPORT_PATH = "/api/csp-report";

/**
 * R1576: hex, not base64. The nonce is also written into the inline RSC payload as a quoted string, and Google reads
 * quoted strings that start with "/" in inline scripts as links: one base64 nonce in 64 starts with "/", so Search
 * Console filled up with 23-character junk URLs (/0AY0uaVrzxVjg9aOfU+YQ==, /1O1DHYs6LSj99IkXIWsqA== ...). Hex has no
 * "/" (or "+" or "="), still 128 bits, and is a valid CSP nonce.
 */
export function newNonce() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function buildCsp(nonce: string, dev = process.env.NODE_ENV !== "production") {
  return [
    "default-src 'self'",
    // Dev only: React Refresh evaluates modules with eval.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https: 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    // Framer Motion, Next's font and route styles write inline style attributes; styles can't run code.
    // R1367: accounts.google.com/gsi/style is the stylesheet Google's sign-in script loads for its button and One Tap
    // prompt; blocked, the button lost its styling and every page with it logged a CSP error.
    "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data: https://checkout.razorpay.com",
    // Direct uploads go to the storage bucket, sign-in to Supabase, live updates over wss. blob: because the caption
    // transcriber reads the just-uploaded video back from its local object URL (fetch(blob:)) before the CDN copy exists.
    "connect-src 'self' https: wss: blob:",
    // accounts.google.com: Google One Tap draws its prompt in an iframe (components/auth/GoogleOneTap.tsx).
    // R1461: docs.google.com draws the Google Drive picker (apis.google.com and content.googleapis.com carry its
    // messages on some builds); www.dropbox.com the Dropbox chooser when it opens in place.
    "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://www.youtube.com https://www.youtube-nocookie.com https://accounts.google.com https://docs.google.com https://apis.google.com https://content.googleapis.com https://www.dropbox.com",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    // Forms only post back to us (form-action has no default-src fallback).
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
    `report-uri ${CSP_REPORT_PATH}`,
    "report-to csp",
  ].join("; ");
}
