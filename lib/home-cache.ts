import "server-only";
import { cached, invalidate } from "./cache";

/**
 * R1555: the slow optional Home cards (the subscribe greeting, the founding seat, the setup flow, the Intelligence
 * pulse), kept a short while per workspace and person, so coming back to Home, a background preload of it and the
 * page bringing itself up to date reuse one read instead of making five to fifteen queries each time.
 *
 * - Short: HOME_CARDS_MS. Anything that changes without the person doing it (a post going out, a payment webhook)
 *   shows within that time.
 * - Anything the person does clears it at once: every write through route() (lib/http.ts) forgets the workspace's
 *   copies, and so does a newly connected account (lib/accounts.ts), which arrives on a GET callback.
 * - Single-flight (lib/cache.ts): a card read that runs past the page's wait still lands here for the next visit.
 * - Keyed on the workspace AND the person signed in: a teammate never sees the owner's greeting or setup state.
 */
export const HOME_CARDS_MS = 30_000;

export const homeKey = (ownerId: string, personId: string, part: string) => `home:${ownerId}:${personId}:${part}`;

export function homeCached<T>(who: { id: string; actor?: { id: string } | null }, part: string, load: () => Promise<T>): Promise<T> {
  return cached(homeKey(who.id, who.actor?.id ?? who.id, part), HOME_CARDS_MS, load);
}

/** Forget every Home copy kept for this workspace (any person in it). */
export function forgetHome(ownerId: string) {
  if (ownerId) invalidate(`home:${ownerId}:`);
}
