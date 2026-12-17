/*
 * R1501: the DOM types components/liquid-glass (copied verbatim) uses that TypeScript 5.5's lib does not have yet
 * (5.6 adds them). Interfaces only, so they merge with the real ones once TypeScript is upgraded.
 */
interface ViewTransition {
  readonly finished: Promise<undefined>;
  readonly ready: Promise<undefined>;
  readonly updateCallbackDone: Promise<undefined>;
  skipTransition(): void;
}
interface Document {
  startViewTransition(callback?: () => void | Promise<void>): ViewTransition;
}
interface CSSStyleDeclaration {
  boxDecorationBreak: string;
}
