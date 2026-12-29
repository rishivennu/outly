import { createHash, randomBytes } from "node:crypto";

export function pkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}
export const newState = () => randomBytes(24).toString("base64url");

export async function formPost(url: string, body: Record<string, string>, headers: Record<string, string> = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(body),
    // R1619: token exchanges and refreshes had no deadline. A token endpoint that hung held the account's single-flight
    // refresh, and every send on that account waited behind it until the job died. A timeout is a NETWORK error: retried.
    signal: AbortSignal.timeout(20_000),
  });
}
