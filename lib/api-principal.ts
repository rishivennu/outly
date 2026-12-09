import { AsyncLocalStorage } from "node:async_hooks";
import type { SessionUser } from "./auth";

/**
 * R1424: who an /api/v1 request acts as, set from its API key for the length of the request. getCurrentUser,
 * requestScope and activeProfile answer from it first, so every existing ownership and reach check sees the key's
 * person (a team member's key gets exactly that member's reach) and no cookie is ever read for it.
 * Kept on globalThis so every bundle of the server shares one store.
 */
const g = globalThis as unknown as { __apiPrincipal?: AsyncLocalStorage<SessionUser> };
const store = (g.__apiPrincipal ??= new AsyncLocalStorage<SessionUser>());

export const apiPrincipal = (): SessionUser | null => store.getStore() ?? null;

export const runAsApiPrincipal = <T>(user: SessionUser, fn: () => Promise<T>): Promise<T> => store.run(user, fn);
