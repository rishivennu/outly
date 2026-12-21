"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Film, ImageIcon, Lock, MessageCircle, Plus, RefreshCw, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Counter, Input, Label, Textarea } from "@/components/ui/field";
import { ChipInput } from "@/components/ui/chip-input";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { SwitchRow } from "@/components/settings/notifications/parts";
import { cleanKeywords, cleanRule, keywordHit, LIMITS, ruleProblem, RuleFields, ruleTitle, type PostMode, type RuleInput, type RuleView } from "@/lib/auto-replies/core";
import type { AccountOption, PostOption } from "@/lib/auto-replies/store";
import { cn } from "@/lib/utils";
import { SMALL_BTN, When } from "@/components/agent/bits";
import { overlapping } from "@/lib/auto-replies/view-core";
import { AccountAvatar } from "./RuleCard";
import { arApi, errWords, LINE } from "./parts";

/**
 * R1455: making or changing a keyword auto-reply, in the order SuperProfile uses: which post, which words, what to send,
 * then a last look. Each step is checked before the next; the server checks the whole rule again (lib/auto-replies/core.ts).
 * R1552 (12-21): five steps. Account and content (with the name), Trigger (with a clash warning against the account's other
 * live automations), Response (public reply and message together), Preview (the conversation as the commenter sees it) and
 * Review (what it needs and its limits). Nothing is shown as saved until the server answers.
 */

const STEPS = ["Content", "Trigger", "Response", "Preview", "Review"] as const;
const HEADINGS = ["Account and content", "What starts it", "What it sends", "How it looks to them", "Check and save"] as const;
const LAST = STEPS.length - 1;

interface Draft {
  socialAccountId: string;
  name: string;
  postMode: PostMode;
  mediaId: string | null;
  mediaTitle: string | null;
  mediaUrl: string | null;
  anyComment: boolean;
  keywords: string[];
  replyOn: boolean;
  replies: string[];
  dmOn: boolean;
  dmText: string;
  buttonOn: boolean;
  buttonLabel: string;
  buttonUrl: string;
  active: boolean;
}

function startDraft(rule: RuleView | null, accounts: AccountOption[]): Draft {
  if (rule)
    return {
      socialAccountId: rule.socialAccountId,
      name: rule.name,
      postMode: rule.postMode,
      mediaId: rule.mediaId,
      mediaTitle: rule.mediaTitle,
      mediaUrl: rule.mediaUrl,
      anyComment: rule.keywords.length === 0,
      keywords: rule.keywords,
      replyOn: rule.replies.length > 0,
      replies: rule.replies.length ? rule.replies : [""],
      dmOn: !!rule.dmText,
      dmText: rule.dmText,
      buttonOn: !!rule.buttonUrl,
      buttonLabel: rule.buttonLabel,
      buttonUrl: rule.buttonUrl,
      active: rule.active,
    };
  return {
    socialAccountId: accounts[0]?.id ?? "",
    name: "",
    postMode: "specific",
    mediaId: null,
    mediaTitle: null,
    mediaUrl: null,
    anyComment: false,
    keywords: [],
    replyOn: true,
    replies: ["Sent you a message. Check your DMs."],
    dmOn: true,
    dmText: "",
    buttonOn: false,
    buttonLabel: "",
    buttonUrl: "",
    active: true,
  };
}

function toInput(d: Draft): RuleInput {
  const button = d.dmOn && d.buttonOn;
  return {
    socialAccountId: d.socialAccountId,
    name: d.name,
    postMode: d.postMode,
    mediaId: d.postMode === "specific" ? d.mediaId : null,
    mediaTitle: d.postMode === "specific" ? d.mediaTitle : null,
    mediaUrl: d.postMode === "specific" ? d.mediaUrl : null,
    keywords: d.anyComment ? [] : d.keywords,
    replies: d.replyOn ? d.replies : [],
    dmText: d.dmOn ? d.dmText : "",
    buttonLabel: button ? d.buttonLabel : "",
    buttonUrl: button ? d.buttonUrl : "",
    active: d.active,
  };
}

/** What stops the whole rule from saving, or null. The same checks the server runs. */
function wholeProblem(d: Draft): string | null {
  const p = RuleFields.safeParse(toInput(d));
  if (!p.success) return p.error.issues[0]?.message ?? "Check the fields and try again.";
  return ruleProblem(cleanRule(p.data));
}

/** What stops step `i`, or null. */
function stepProblem(d: Draft, i: number): string | null {
  if (i === 0) {
    if (!d.socialAccountId) return "Pick the Instagram account.";
    if (d.name.trim().length > LIMITS.name) return `A name can have up to ${LIMITS.name} characters.`;
    if (d.postMode === "specific" && !d.mediaId) return "Pick the post this auto-reply is for.";
  }
  if (i === 1) {
    if (!d.anyComment && !cleanKeywords(d.keywords).length) return "Add at least one keyword, or choose Any comment.";
  }
  if (i === 2) {
    if (d.replyOn) {
      if (!d.replies.some((r) => r.trim())) return "Write a public reply, or switch public replies off.";
      if (d.replies.some((r) => r.trim().length > LIMITS.replyChars)) return `A public reply can have up to ${LIMITS.replyChars} characters.`;
    }
    if (!d.dmOn && !d.replyOn) return "Switch on the message or a public reply, so the auto-reply has something to send.";
    if (d.dmOn && !d.dmText.trim()) return "Write the message, or switch it off.";
    const max = d.buttonOn ? LIMITS.dmCharsWithButton : LIMITS.dmChars;
    if (d.dmOn && d.dmText.trim().length > max) return `${d.buttonOn ? "With a button, the" : "The"} message can have up to ${max} characters.`;
    if (d.dmOn && d.buttonOn) return wholeProblem(d);
  }
  if (i >= 3) return wholeProblem(d);
  return null;
}

/** Centered on screen at lg+: top and bottom 0 with auto margins and a fit-content height (capped by the Sheet's max-h). */
const WINDOW = "lg:top-0 lg:bottom-0 lg:my-auto lg:h-fit lg:w-[min(720px,calc(100vw-4rem))]";

const OPTION = "flex min-h-11 min-w-0 cursor-pointer items-start gap-3 rounded-2xl px-3 py-2.5 hairline transition-colors";
const RADIO = "mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime-ink))]";

function Choice({ name, checked, onChange, title, line, disabled }: { name: string; checked: boolean; onChange: () => void; title: string; line?: string; disabled?: boolean }) {
  return (
    <label className={cn(OPTION, checked ? "bg-secondary/80" : "bg-transparent [@media(hover:hover)]:hover:bg-secondary/40", disabled && "cursor-not-allowed opacity-60")}>
      <input type="radio" name={name} className={RADIO} checked={checked} onChange={onChange} disabled={disabled} />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{title}</span>
        {line && <span className="block text-[12.5px] text-muted-foreground">{line}</span>}
      </span>
    </label>
  );
}

export function RuleBuilder({
  open,
  onOpenChange,
  rule,
  accounts,
  rules = [],
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  rule: RuleView | null;
  accounts: AccountOption[];
  /** The owner's other automations, for the clash warning on the Trigger step. */
  rules?: readonly RuleView[];
  onSaved: (r: RuleView) => void;
}) {
  const toast = useToast();
  const [d, setD] = useState<Draft>(() => startDraft(rule, accounts));
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  const set = (p: Partial<Draft>) => {
    setD((x) => ({ ...x, ...p }));
    setError(null);
  };
  // The furthest step that may be opened: every step before it is complete.
  const reach = useMemo(() => {
    for (let i = 0; i < LAST; i++) if (stepProblem(d, i)) return i;
    return LAST;
  }, [d]);

  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = true;
  }, [step]);

  const go = (i: number) => {
    setError(null);
    setStep(i);
  };
  const next = () => {
    const why = stepProblem(d, step);
    if (why) return setError(why);
    go(step + 1);
  };

  const save = async () => {
    const why = stepProblem(d, LAST);
    if (why) return setError(why);
    setSaving(true);
    try {
      const input = toInput(d);
      const res = rule
        ? await arApi<{ rule: RuleView }>(`/api/auto-replies/${rule.id}`, { method: "PATCH", json: input })
        : await arApi<{ rule: RuleView }>("/api/auto-replies", { method: "POST", json: input });
      toast(!res.rule.active ? "Auto-reply saved. It is off." : rule ? "Auto-reply saved." : "Auto-reply is on. It answers new comments from now on.", "ok");
      onSaved(res.rule);
    } catch (e) {
      setError(errWords(e));
    } finally {
      setSaving(false);
    }
  };

  const account = accounts.find((a) => a.id === d.socialAccountId);
  const clashes = useMemo(
    () => (d.active ? overlapping({ socialAccountId: d.socialAccountId, postMode: d.postMode, mediaId: d.mediaId, keywords: d.anyComment ? [] : d.keywords }, rules, rule?.id ?? null) : []),
    [d.active, d.socialAccountId, d.postMode, d.mediaId, d.anyComment, d.keywords, rules, rule?.id],
  );
  const onAccount = rules.filter((r) => r.socialAccountId === d.socialAccountId && r.id !== rule?.id).length;

  return (
    // R1473: a centered window on desktop, wide and as tall as the step needs (up to 88% of the screen), so the whole step
    // is in view; phones keep the bottom sheet.
    <Sheet open={open} onOpenChange={onOpenChange} title={rule ? "Edit automation" : "New automation"} side="center" className={WINDOW}>
      <div style={LINE}>
        <ol className="grid grid-cols-5 gap-1 rounded-full bg-secondary/60 p-1 hairline" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s} className="min-w-0">
              <button
                type="button"
                onClick={() => go(i)}
                disabled={i > reach || saving}
                aria-current={i === step ? "step" : undefined}
                className={cn(
                  "flex min-h-[36px] w-full items-center justify-center gap-1 rounded-full px-1.5 text-[12px] font-medium sm:px-2 sm:text-[13px] touch:min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50",
                  i === step ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
                )}
              >
                {i < step && <Check className="hidden h-3.5 w-3.5 shrink-0 sm:block" aria-hidden="true" />}
                <span className="truncate">{s}</span>
                {i < step && <span className="sr-only">, done</span>}
              </button>
            </li>
          ))}
        </ol>

        <h3 ref={heading} tabIndex={-1} className="mt-5 text-[15px] font-semibold tracking-tight outline-none">
          {HEADINGS[step]}
        </h3>
        <p className="sr-only" aria-live="polite">{`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}</p>

        <div className="mt-3">
          {step === 0 && <PostStep d={d} set={set} accounts={accounts} editing={!!rule} />}
          {step === 1 && <TriggerStep d={d} set={set} clashes={clashes} />}
          {step === 2 && <ResponseStep d={d} set={set} />}
          {step === 3 && <PreviewStep d={d} account={account ?? null} />}
          {step === 4 && <ReviewStep d={d} set={set} handle={account?.username ?? "Instagram"} clashes={clashes.length} onAccount={onAccount} editing={!!rule} />}
        </div>

        {error && (
          <p role="alert" className="mt-4 text-[13px] font-medium text-destructive">
            {error}
          </p>
        )}

        <div className="mt-6 flex items-center justify-between gap-3">
          {step > 0 ? (
            <Button variant="subtle" onClick={() => go(step - 1)} disabled={saving}>
              Back
            </Button>
          ) : (
            <span />
          )}
          {step < LAST ? (
            <Button variant="lime" onClick={next}>
              Next
            </Button>
          ) : (
            <Button variant="lime" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving" : rule ? "Save changes" : d.active ? "Save and turn on" : "Save automation"}
            </Button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

type StepProps = { d: Draft; set: (p: Partial<Draft>) => void };

function PostStep({ d, set, accounts, editing }: StepProps & { accounts: AccountOption[]; editing: boolean }) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <fieldset className="grid min-w-0 grid-cols-1 gap-2">
        <legend className="mb-2 text-[13px] font-medium text-muted-foreground">Instagram account</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {accounts.map((a) => (
            <AccountChoice
              key={a.id}
              account={a}
              checked={d.socialAccountId === a.id}
              onChange={() => set({ socialAccountId: a.id, mediaId: null, mediaTitle: null, mediaUrl: null })}
              disabled={editing && d.socialAccountId !== a.id}
            />
          ))}
        </div>
        {editing && accounts.length > 1 && <p className="text-[12.5px] text-muted-foreground">An automation stays on its account. Make a new one for another account.</p>}
      </fieldset>
      <div>
        <Label htmlFor="ar-name">
          Automation name <Counter value={d.name.trim().length} max={LIMITS.name} />
        </Label>
        <Input id="ar-name" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={ruleTitle({ name: "", keywords: cleanKeywords(d.anyComment ? [] : d.keywords), postMode: d.postMode })} aria-describedby="ar-name-d" />
        <p id="ar-name-d" className="mt-1.5 text-[12.5px] text-muted-foreground">
          Optional. Left empty, it is named after its keywords.
        </p>
      </div>
      <fieldset className="grid min-w-0 grid-cols-1 gap-2">
        <legend className="mb-2 text-[13px] font-medium text-muted-foreground">Answer comments on</legend>
        <Choice name="ar-mode" checked={d.postMode === "specific"} onChange={() => set({ postMode: "specific" })} title="A specific post or reel" />
        <Choice name="ar-mode" checked={d.postMode === "next"} onChange={() => set({ postMode: "next" })} title="Your next post" line="The first post or reel you publish after saving." />
        <Choice name="ar-mode" checked={d.postMode === "any"} onChange={() => set({ postMode: "any" })} title="Any post or reel" line="Every post, now and later." />
      </fieldset>
      {d.postMode === "specific" && d.socialAccountId && <PostPicker key={d.socialAccountId} account={d.socialAccountId} d={d} set={set} />}
    </div>
  );
}

function AccountChoice({ account, checked, onChange, disabled }: { account: AccountOption; checked: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <label className={cn(OPTION, "items-center", checked ? "bg-secondary/80" : "bg-transparent [@media(hover:hover)]:hover:bg-secondary/40", disabled && "cursor-not-allowed opacity-60")}>
      <input type="radio" name="ar-account" className={cn(RADIO, "mt-0")} checked={checked} onChange={onChange} disabled={disabled} />
      <AccountAvatar username={account.username} avatar={account.avatar} size={32} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">@{account.username.replace(/^@/, "")}</span>
        <span className="block text-[12px] text-muted-foreground">Instagram</span>
      </span>
    </label>
  );
}

function PostPicker({ account, d, set }: StepProps & { account: string }) {
  const [posts, setPosts] = useState<PostOption[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    setPosts(null);
    setProblem(null);
    try {
      const r = await arApi<{ posts: PostOption[] }>(`/api/auto-replies/posts?account=${encodeURIComponent(account)}`);
      setPosts(r.posts);
    } catch (e) {
      setProblem(errWords(e));
    }
  }, [account]);
  useEffect(() => {
    void load();
  }, [load]);

  const listed = !!posts && !!d.mediaId && posts.some((p) => p.id === d.mediaId);
  return (
    <section aria-labelledby="ar-posts" className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <h4 id="ar-posts" className="text-[13px] font-medium text-muted-foreground">
          Your newest posts
        </h4>
        <button type="button" className={SMALL_BTN} onClick={() => void load()} disabled={!posts && !problem}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh
        </button>
      </div>
      {d.mediaId && posts && !listed && (
        <p className="rounded-2xl bg-secondary/60 px-3 py-2 text-[13px] [overflow-wrap:anywhere]">
          Picked: {d.mediaTitle || "an older post"}
          {d.mediaUrl && (
            <>
              {" "}
              <a href={d.mediaUrl} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-4">
                Open on Instagram
              </a>
            </>
          )}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-[13px] text-muted-foreground">
          {problem}
        </p>
      )}
      {!posts && !problem && (
        <p role="status" className="text-[13px] text-muted-foreground">
          Loading your posts
        </p>
      )}
      {posts && posts.length === 0 && <p className="text-[13px] text-muted-foreground">No posts on this account yet. Choose Your next post instead.</p>}
      {posts && posts.length > 0 && (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Posts">
          {posts.map((p) => {
            const on = d.mediaId === p.id;
            return (
              <li key={p.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ mediaId: p.id, mediaTitle: p.title.slice(0, 200) || null, mediaUrl: p.url })}
                  className={cn(
                    "group relative block w-full overflow-hidden rounded-2xl text-left hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    on && "shadow-[0_0_0_2.5px_hsl(var(--foreground))]",
                  )}
                >
                  <span className="relative block aspect-square bg-secondary">
                    {p.thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                    ) : (
                      <span className="grid h-full w-full place-items-center text-muted-foreground">{p.kind === "video" ? <Film className="h-6 w-6" aria-hidden="true" /> : <ImageIcon className="h-6 w-6" aria-hidden="true" />}</span>
                    )}
                    {on && (
                      <span className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-foreground text-background" aria-hidden="true">
                        <Check className="h-3.5 w-3.5" />
                      </span>
                    )}
                  </span>
                  <span className="block px-2 py-1.5">
                    <span className="line-clamp-2 text-[12px] font-medium leading-snug [overflow-wrap:anywhere]">{p.title || (p.kind === "video" ? "Reel" : "Post")}</span>
                    <span className="block text-[11.5px] text-muted-foreground">
                      <When at={p.at} /> · {p.comments.toLocaleString()} {p.comments === 1 ? "comment" : "comments"}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const oneSpace = (s: string) => s.replace(/\s+/g, " ").trim();

function TriggerStep({ d, set, clashes }: StepProps & { clashes: readonly RuleView[] }) {
  const [sample, setSample] = useState("");
  const hit = sample.trim() ? (d.anyComment ? "any" : keywordHit(sample, d.keywords)) : null;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <fieldset className="grid min-w-0 grid-cols-1 gap-2">
        <legend className="mb-2 text-[13px] font-medium text-muted-foreground">Answer when a comment has</legend>
        <Choice name="ar-trigger" checked={!d.anyComment} onChange={() => set({ anyComment: false })} title="Specific words" />
        <Choice name="ar-trigger" checked={d.anyComment} onChange={() => set({ anyComment: true })} title="Any comment" line="Every new comment gets an answer." />
      </fieldset>

      {!d.anyComment && (
        <div>
          <Label htmlFor="ar-keywords">
            Keywords
            <span className="tabular text-xs text-muted-foreground" aria-hidden="true">
              {d.keywords.length}/{LIMITS.keywords}
            </span>
          </Label>
          <ChipInput id="ar-keywords" value={d.keywords} onChange={(keywords) => set({ keywords })} normalize={oneSpace} max={LIMITS.keywords} maxLength={LIMITS.keywordChars} placeholder="guide, link, price" aria-describedby="ar-keywords-d" />
          <p id="ar-keywords-d" className="mt-1.5 text-[12.5px] text-muted-foreground">
            Whole words, any case: guide answers &ldquo;Guide pls&rdquo; but not &ldquo;guided&rdquo;.
          </p>
        </div>
      )}

      <div>
        <Label htmlFor="ar-sample">Try a comment</Label>
        <Input id="ar-sample" value={sample} onChange={(e) => setSample(e.target.value)} placeholder="Send me the guide please" maxLength={300} />
        {sample.trim() && (
          <p className="mt-1.5 text-[13px] font-medium" aria-live="polite">
            {hit === "any" ? "This gets an answer." : hit ? `This gets an answer: it has \u201c${hit}\u201d.` : "No answer: none of the keywords are in it."}
          </p>
        )}
      </div>

      {clashes.length > 0 && (
        <div role="status" className="flex items-start gap-2.5 rounded-2xl bg-amber-500/10 px-3 py-2.5 text-[13px] hairline">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          <p className="min-w-0 [overflow-wrap:anywhere]">
            <span className="font-medium">Overlaps with {clashes.length === 1 ? `\u201c${clashes[0].name}\u201d` : `${clashes.length} live automations`}.</span>{" "}
            Both answer the same comments on the same posts. Instagram allows one message per comment, so only one of them can send it.
          </p>
        </div>
      )}
    </div>
  );
}

function ResponseStep({ d, set }: StepProps) {
  const max = d.buttonOn ? LIMITS.dmCharsWithButton : LIMITS.dmChars;
  const setReply = (i: number, v: string) => set({ replies: d.replies.map((r, j) => (j === i ? v : r)) });
  return (
    <div className="grid gap-4">
      <div className="rounded-2xl px-3 hairline">
        <SwitchRow id="ar-reply-on" label="Reply under the comment" hint="One of these is picked at random each time." on={d.replyOn} onChange={(replyOn) => set({ replyOn })} />
        {d.replyOn && (
          <div className="grid gap-3 pb-3">
            {d.replies.map((r, i) => (
              <div key={i}>
                <Label htmlFor={`ar-reply-${i}`}>
                  {d.replies.length > 1 ? `Public reply ${i + 1}` : "Public reply"} <Counter value={r.trim().length} max={LIMITS.replyChars} />
                </Label>
                <div className="flex items-start gap-2">
                  <Textarea id={`ar-reply-${i}`} rows={2} value={r} onChange={(e) => setReply(i, e.target.value)} placeholder="Sent you a message. Check your DMs." className="flex-1" />
                  {d.replies.length > 1 && (
                    <button type="button" className={cn(SMALL_BTN, "w-11 justify-center px-0")} onClick={() => set({ replies: d.replies.filter((_, j) => j !== i) })} aria-label={`Remove public reply ${i + 1}`}>
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            ))}
            {d.replies.length < LIMITS.replies && (
              <button type="button" className={cn(SMALL_BTN, "justify-self-start")} onClick={() => set({ replies: [...d.replies, ""] })}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add another version
              </button>
            )}
          </div>
        )}
      </div>
      <div className="rounded-2xl px-3 hairline">
        <SwitchRow id="ar-dm-on" label="Send a private message" hint="Instagram allows one message per comment, within 7 days of it." on={d.dmOn} onChange={(dmOn) => set({ dmOn })} />
        {d.dmOn && (
          <div className="grid gap-4 pb-3">
            <div>
              <Label htmlFor="ar-dm">
                Message <Counter value={d.dmText.trim().length} max={max} />
              </Label>
              <Textarea id="ar-dm" rows={5} value={d.dmText} onChange={(e) => set({ dmText: e.target.value })} placeholder="Here is the guide you asked for." />
            </div>
            <SwitchRow id="ar-button-on" label="Add a link button" on={d.buttonOn} onChange={(buttonOn) => set({ buttonOn })} />
            {d.buttonOn && (
              <>
                <div>
                  <Label htmlFor="ar-button-label">
                    Button text <Counter value={d.buttonLabel.trim().length} max={LIMITS.buttonChars} />
                  </Label>
                  <Input id="ar-button-label" value={d.buttonLabel} onChange={(e) => set({ buttonLabel: e.target.value })} placeholder="Get the guide" />
                </div>
                <div>
                  <Label htmlFor="ar-button-url">Link</Label>
                  <Input id="ar-button-url" type="url" inputMode="url" autoComplete="url" value={d.buttonUrl} onChange={(e) => set({ buttonUrl: e.target.value })} placeholder="https://" maxLength={LIMITS.urlChars} />
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {!d.dmOn && d.replyOn && <p className="text-[13px] text-muted-foreground">Only the public reply is sent.</p>}
    </div>
  );
}

/** R1552: the conversation as the commenter sees it, built from the draft only (no sample numbers). */
function PreviewStep({ d, account }: { d: Draft; account: AccountOption | null }) {
  const input = toInput(d);
  const handle = account ? `@${account.username.replace(/^@/, "")}` : "You";
  const comment = d.anyComment ? "Love this!" : `Can I get the ${cleanKeywords(d.keywords)[0] ?? "link"}?`;
  const replies = input.replies.map((r) => r.trim()).filter(Boolean);
  const dm = input.dmText.trim();
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <figure className="rounded-2xl bg-secondary/40 p-3 hairline">
        <figcaption className="mb-3 flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground">
          <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" /> Under the post
        </figcaption>
        <div className="grid gap-3 text-[13.5px]">
          <div>
            <p className="text-[12px] font-semibold text-muted-foreground">A follower comments</p>
            <p className="mt-1 [overflow-wrap:anywhere]">{comment}</p>
          </div>
          {replies.length ? (
            <div className="ml-6 border-l-2 border-[hsl(var(--lime-ink)/0.5)] pl-3">
              <p className="flex items-center gap-1.5 text-[12px] font-semibold">
                {account && <AccountAvatar username={account.username} avatar={account.avatar} size={18} />}
                {handle} replies
              </p>
              <p className="mt-1 [overflow-wrap:anywhere]">{replies[0]}</p>
              {replies.length > 1 && <p className="mt-1 text-[12px] text-muted-foreground">{`Or one of ${replies.length - 1} other ${replies.length === 2 ? "version" : "versions"}, picked at random.`}</p>}
            </div>
          ) : (
            <p className="text-[12.5px] text-muted-foreground">No public reply.</p>
          )}
        </div>
      </figure>
      <figure className="rounded-2xl bg-secondary/40 p-3 hairline">
        <figcaption className="mb-3 flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground">
          <Send className="h-3.5 w-3.5" aria-hidden="true" /> In their messages
        </figcaption>
        {dm ? (
          <div className="max-w-[320px] rounded-[20px] rounded-bl-md bg-background p-3 text-[13.5px] hairline">
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{dm}</p>
            {input.buttonLabel && <span className="mt-2.5 flex min-h-10 items-center justify-center rounded-xl bg-secondary px-3 text-[13px] font-semibold [overflow-wrap:anywhere]">{input.buttonLabel}</span>}
          </div>
        ) : (
          <p className="text-[12.5px] text-muted-foreground">No private message: only the public reply is sent.</p>
        )}
      </figure>
      <p className="text-[12.5px] text-muted-foreground lg:col-span-2">A preview. The comment is an example; real comments are answered as they arrive.</p>
    </div>
  );
}

function ReviewStep({ d, set, handle, clashes, onAccount, editing }: StepProps & { handle: string; clashes: number; onAccount: number; editing: boolean }) {
  const input = toInput(d);
  const title = d.name.trim() || ruleTitle({ name: "", keywords: cleanKeywords(input.keywords), postMode: d.postMode });
  const posts = d.postMode === "any" ? "Any post or reel" : d.postMode === "next" ? "Your next post" : d.mediaTitle || "One post";
  const replies = input.replies.map((r) => r.trim()).filter(Boolean);
  const full = !editing && onAccount >= LIMITS.rulesPerAccount;
  return (
    <div className="grid gap-4">
      {d.anyComment && d.postMode === "any" && <p className="rounded-2xl bg-secondary/70 px-3 py-2 text-[13px] font-medium">This answers every new comment on every post.</p>}
      <dl className="grid gap-2 rounded-2xl bg-secondary/40 p-3 text-[13px]">
        <Row term="Name" value={title} />
        <Row term="Account" value={`@${handle.replace(/^@/, "")}`} />
        <Row term="Content" value={posts} />
        <Row term="Trigger" value={input.keywords.length ? cleanKeywords(input.keywords).join(", ") : "Any comment"} />
        <Row term="Public reply" value={replies.length ? (replies.length === 1 ? replies[0] : `${replies.length} versions, picked at random`) : "Off"} />
        <Row term="Message" value={input.dmText.trim() ? (input.buttonLabel ? `On, with a "${input.buttonLabel}" button` : "On") : "Off"} />
      </dl>
      <section aria-labelledby="ar-needs" className="grid gap-2 text-[13px]">
        <h4 id="ar-needs" className="text-[13px] font-medium text-muted-foreground">
          What it needs
        </h4>
        <ul className="grid gap-1.5">
          <li className="flex items-start gap-2">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>{input.dmText.trim() ? "Comment and message access on Instagram. If either is missing, the rule shows Restricted and sends nothing." : "Comment access on Instagram."}</span>
          </li>
          {input.dmText.trim() && (
            <li className="flex items-start gap-2">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>Instagram allows one private message per comment, sent within 7 days of it.</span>
            </li>
          )}
          <li className="flex items-start gap-2">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>{`Up to ${LIMITS.rulesPerAccount} automations per account. This account has ${onAccount} other${onAccount === 1 ? "" : "s"}.`}</span>
          </li>
        </ul>
      </section>
      {clashes > 0 && (
        <p role="status" className="flex items-start gap-2 rounded-2xl bg-amber-500/10 px-3 py-2 text-[13px] hairline">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          <span>{`It overlaps with ${clashes === 1 ? "another live automation" : `${clashes} live automations`}. See the Trigger step.`}</span>
        </p>
      )}
      {full && (
        <p role="alert" className="text-[13px] font-medium text-destructive">
          {`This account already has ${LIMITS.rulesPerAccount} automations. Delete one to add another.`}
        </p>
      )}
      <div className="rounded-2xl px-3 hairline">
        <SwitchRow id="ar-active" label="Turn on when saved" hint={d.active ? "Answers comments made from now on." : "Saved, but nothing is sent until you turn it on."} on={d.active} onChange={(active) => set({ active })} />
      </div>
    </div>
  );
}

function Row({ term, value }: { term: string; value: string }) {
  return (
    <div className="grid grid-cols-[104px_1fr] gap-2">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}
