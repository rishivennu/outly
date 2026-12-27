import { NextResponse, type NextRequest } from "next/server";
import { clientIp, HttpError, route } from "@/lib/http";
import { downloadByOrder, downloadByToken } from "@/lib/store/orders";
import { REF_RE, TOKEN_RE } from "@/lib/store/rules";

/**
 * R1594 every paid download: ?t=<emailed token> or ?o=<ref>&k=<order key>. The answer is a redirect to a storage
 * link that lives two minutes for the exact version bought; the file itself never has a public address.
 *
 * A buyer taps this from an email or a page, so a refusal (expired, limit, refunded, storage down) goes back to the
 * page the link came from with the reason's code, where it is said in words. A script still gets the JSON error.
 */
const NO_STORE = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };

function backTo(req: NextRequest, code: string): string | null {
  const q = req.nextUrl.searchParams;
  const t = q.get("t");
  const o = q.get("o");
  const k = q.get("k");
  const e = /^[A-Z_]{2,30}$/.test(code) ? code : "ERROR";
  if (t && TOKEN_RE.test(t)) return `/store/access/${t}?e=${e}`;
  if (o && k && REF_RE.test(o) && TOKEN_RE.test(k)) return `/store/order/confirmation?o=${encodeURIComponent(o)}&k=${encodeURIComponent(k)}&e=${e}`;
  return null;
}

const browser = (req: NextRequest) => req.headers.get("sec-fetch-mode") === "navigate" || /text\/html/.test(req.headers.get("accept") ?? "");

export const GET = route(
  async (req) => {
    const q = req.nextUrl.searchParams;
    const meta = { ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? "" };
    const t = q.get("t");
    const o = q.get("o");
    const k = q.get("k");
    try {
      let url: string;
      if (t) url = await downloadByToken(t, meta);
      else if (o && k && REF_RE.test(o) && TOKEN_RE.test(k)) url = await downloadByOrder(o, k, meta);
      else throw new HttpError(404, "That download link isn't right.", "NOT_FOUND");
      return NextResponse.redirect(url, { status: 302, headers: NO_STORE });
    } catch (e) {
      const to = e instanceof HttpError && browser(req) ? backTo(req, e.code ?? "ERROR") : null;
      if (to) return NextResponse.redirect(new URL(to, req.url), { status: 303, headers: NO_STORE });
      throw e;
    }
  },
  { auth: false, limit: [20, 60_000] },
);
