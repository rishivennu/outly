/**
 * R1624: "the last request wins". A page that refetches when a filter changes calls `next()` for every request: the
 * one before it is aborted, and `live()` says whether an answer still belongs to what is on screen. An answer that is
 * no longer live is dropped, so numbers or conversations of the last profile never appear under the new one, however
 * the network orders them. Pure, so the rule is tested without a browser.
 */
export type Turn = { signal: AbortSignal; live: () => boolean };
export function latest() {
  let n = 0;
  let c: AbortController | null = null;
  return {
    next(): Turn {
      c?.abort();
      const mine = (c = new AbortController());
      const id = ++n;
      return { signal: mine.signal, live: () => id === n };
    },
    stop() {
      n++;
      c?.abort();
      c = null;
    },
  };
}
