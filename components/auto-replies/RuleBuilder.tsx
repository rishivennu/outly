"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Film, ImageIcon, Plus, RefreshCw, X } from "lucide-react";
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
import { arApi, errWords, LINE } from "./parts";

/**
 * R1455: making or changing a keyword auto-reply, in the order SuperProfile uses: which post, which words, what to send,
 * then a last look. Each step is checked before the next; the server checks the whole rule again (lib/auto-replies/core.ts).
 */

const STEPS = ["Post", "Trigger", "Message", "Review"] as const;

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
    if (d.postMode === "specific" && !d.mediaId) return "Pick the post this auto-reply is for.";
  }
  if (i === 1) {
    if (!d.anyComment && !cleanKeywords(d.keywords).length) return "Add at least one keyword, or choose Any comment.";
    if (d.replyOn) {
      if (!d.replies.some((r) => r.trim())) return "Write a public reply, or switch public replies off.";
      if (d.replies.some((r) => r.trim().length > LIMITS.replyChars)) return `A public reply can have up to ${LIMITS.replyChars} characters.`;
    }
  }
  if (i === 2) {
    if (!d.dmOn && !d.replyOn) return "Switch on the message or a public reply, so the auto-reply has something to send.";
    if (d.dmOn && !d.dmText.trim()) return "Write the message, or switch it off.";
    const max = d.buttonOn ? LIMITS.dmCharsWithButton : LIMITS.dmChars;
    if (d.dmOn && d.dmText.trim().length > max) return `${d.buttonOn ? "With a button, the" : "The"} message can have up to ${max} characters.`;
    if (d.dmOn && d.buttonOn) return wholeProblem(d);
  }
  if (i === 3) return wholeProblem(d);
  return null;
}

/** Centered on screen at lg+: top and bottom 0 with auto margins and a fit-content height (capped by the Sheet's max-h). */
const WINDOW = "lg:top-0 lg:bottom-0 lg:my-auto lg:h-fit lg:w-[min(720px,calc(100vw-4rem))]";

const OPTION = "flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl px-3 py-2.5 hairline transition-colors";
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

export function RuleBuilder({ open, onOpenChange, rule, accounts, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; rule: RuleView | null; accounts: AccountOption[]; onSaved: (r: RuleView) => void }) {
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
    for (let i = 0; i < STEPS.length - 1; i++) if (stepProblem(d, i)) return i;
    return STEPS.length - 1;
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
    const why = stepProblem(d, 3);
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

  return (
    // R1473: a centered window on desktop, wide and as tall as the step needs (up to 88% of the screen), so the whole step
    // is in view; phones keep the bottom sheet.
    <Sheet open={open} onOpenChange={onOpenChange} title={rule ? "Edit auto-reply" : "New auto-reply"} side="center" className={WINDOW}>
      <div style={LINE}>
        <ol className="grid grid-cols-4 gap-1 rounded-full bg-secondary/60 p-1 hairline" aria-label="Steps">
          {STEPS.map((s, i) => (
            <li key={s} className="min-w-0">
              <button
                type="button"
                onClick={() => go(i)}
                disabled={i > reach || saving}
                aria-current={i === step ? "step" : undefined}
                className={cn(
                  "flex min-h-[36px] w-full items-center justify-center gap-1 rounded-full px-2 text-[13px] font-medium touch:min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50",
                  i === step ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
                )}
              >
                {i < step && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                <span className="truncate">{s}</span>
                {i < step && <span className="sr-only">, done</span>}
              </button>
            </li>
          ))}
        </ol>

        <h3 ref={heading} tabIndex={-1} className="mt-5 text-[15px] font-semibold tracking-tight outline-none">
          {["Which posts", "Which comments", "What to send", "Check and save"][step]}
        </h3>

        <div className="mt-3">
          {step === 0 && <PostStep d={d} set={set} accounts={accounts} editing={!!rule} />}
          {step === 1 && <TriggerStep d={d} set={set} />}
          {step === 2 && <MessageStep d={d} set={set} />}
          {step === 3 && <ReviewStep d={d} set={set} handle={account?.username ?? "Instagram"} />}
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
          {step < STEPS.length - 1 ? (
            <Button variant="lime" onClick={next}>
              Next
            </Button>
          ) : (
            <Button variant="lime" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving" : rule ? "Save changes" : "Save auto-reply"}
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
    <div className="grid gap-5">
      {(accounts.length > 1 || editing) && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-[13px] font-medium text-muted-foreground">Instagram account</legend>
          {accounts.map((a) => (
            <Choice
              key={a.id}
              name="ar-account"
              checked={d.socialAccountId === a.id}
              onChange={() => set({ socialAccountId: a.id, mediaId: null, mediaTitle: null, mediaUrl: null })}
              title={a.username}
              disabled={editing && d.socialAccountId !== a.id}
            />
          ))}
          {editing && accounts.length > 1 && <p className="text-[12.5px] text-muted-foreground">An auto-reply stays on its account. Make a new one for another account.</p>}
        </fieldset>
      )}
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-[13px] font-medium text-muted-foreground">Answer comments on</legend>
        <Choice name="ar-mode" checked={d.postMode === "specific"} onChange={() => set({ postMode: "specific" })} title="A specific post or reel" />
        <Choice name="ar-mode" checked={d.postMode === "next"} onChange={() => set({ postMode: "next" })} title="Your next post" line="The first post or reel you publish after saving." />
        <Choice name="ar-mode" checked={d.postMode === "any"} onChange={() => set({ postMode: "any" })} title="Any post or reel" line="Every post, now and later." />
      </fieldset>
      {d.postMode === "specific" && d.socialAccountId && <PostPicker key={d.socialAccountId} account={d.socialAccountId} d={d} set={set} />}
    </div>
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

function TriggerStep({ d, set }: StepProps) {
  const [sample, setSample] = useState("");
  const hit = sample.trim() ? (d.anyComment ? "any" : keywordHit(sample, d.keywords)) : null;
  const setReply = (i: number, v: string) => set({ replies: d.replies.map((r, j) => (j === i ? v : r)) });
  return (
    <div className="grid gap-5">
      <fieldset className="grid gap-2">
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
    </div>
  );
}

function MessageStep({ d, set }: StepProps) {
  const max = d.buttonOn ? LIMITS.dmCharsWithButton : LIMITS.dmChars;
  return (
    <div className="grid gap-4">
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
      {!d.dmOn && <p className="text-[13px] text-muted-foreground">Only the public reply is sent.</p>}
    </div>
  );
}

function ReviewStep({ d, set, handle }: StepProps & { handle: string }) {
  const input = toInput(d);
  const title = ruleTitle({ name: "", keywords: cleanKeywords(input.keywords), postMode: d.postMode });
  const posts = d.postMode === "any" ? "Any post or reel" : d.postMode === "next" ? "Your next post" : d.mediaTitle || "One post";
  const replies = input.replies.map((r) => r.trim()).filter(Boolean);
  return (
    <div className="grid gap-4">
      <div>
        <Label htmlFor="ar-name">
          Name <Counter value={d.name.trim().length} max={LIMITS.name} />
        </Label>
        <Input id="ar-name" value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={title} />
      </div>
      {d.anyComment && d.postMode === "any" && <p className="rounded-2xl bg-secondary/70 px-3 py-2 text-[13px] font-medium">This answers every new comment on every post.</p>}
      <dl className="grid gap-2 rounded-2xl bg-secondary/40 p-3 text-[13px]">
        <Row term="Account" value={handle} />
        <Row term="Posts" value={posts} />
        <Row term="Answers" value={input.keywords.length ? cleanKeywords(input.keywords).join(", ") : "Any comment"} />
        <Row term="Public reply" value={replies.length ? (replies.length === 1 ? replies[0] : `${replies.length} versions, picked at random`) : "Off"} />
      </dl>
      {input.dmText.trim() ? (
        <figure>
          <figcaption className="mb-2 text-[13px] font-medium text-muted-foreground">The message they get</figcaption>
          <div className="max-w-[320px] rounded-[20px] rounded-bl-md bg-secondary/70 p-3 text-[13.5px]">
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{input.dmText.trim()}</p>
            {input.buttonLabel && <span className="mt-2.5 flex min-h-10 items-center justify-center rounded-xl bg-background px-3 text-[13px] font-semibold [overflow-wrap:anywhere]">{input.buttonLabel}</span>}
          </div>
        </figure>
      ) : (
        <p className="text-[13px] text-muted-foreground">No private message: only the public reply is sent.</p>
      )}
      <div className="rounded-2xl px-3 hairline">
        <SwitchRow id="ar-active" label="On" hint={d.active ? "Answers comments made from now on." : "Saved, but nothing is sent."} on={d.active} onChange={(active) => set({ active })} />
      </div>
    </div>
  );
}

function Row({ term, value }: { term: string; value: string }) {
  return (
    <div className="grid grid-cols-[96px_1fr] gap-2">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}
