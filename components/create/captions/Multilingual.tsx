"use client";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, Copy, Languages, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { api, ApiError } from "@/lib/client/api";
import { probeAudio } from "@/lib/client/captions";
import { CAPTION_LANGUAGES, languageName } from "@/lib/captions/languages";
import type { PlatformCopy } from "@/lib/ai/creative";
import { PLATFORM_META, platformLength, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import {
  captionRoom,
  combine,
  combinedText,
  creatorDetection,
  DEFAULT_PLAN,
  defaultChoice,
  detectionLabel,
  detectLanguage,
  editVersion,
  emptyMulti,
  isPlanMode,
  mainLanguage,
  needsPick,
  parseDetection,
  PLAN_LABEL,
  PLAN_MODES,
  planVersions,
  sourceFor,
  splitStory,
  takeVersion,
  VERSION_MAX,
  type CaptionPlan,
  type Detection,
  type MultiMeta,
  type PlanMode,
  type PublishChoice,
  type Source,
  type Version,
} from "@/lib/captions/multilingual-core";

/**
 * R1600: the caption in more than one language on Your caption. The video's language is heard in the background as
 * soon as the file is added (never blocking the upload or the watch), the other version is written right after the
 * watch on the watch's own charge, and every place on Everywhere picks which version it is written from.
 */

type Status = "writing" | "failed";
type Prefs = { plan: CaptionPlan; saved: boolean };
type VersionsAnswer = { versions?: Version[]; tags?: string[]; skipped?: string };
type LanguageAnswer = { detection?: unknown; heard?: string; skipped?: string };

export interface MultilingualDeps {
  ml: MultiMeta | undefined;
  setMl: (f: (m: MultiMeta) => MultiMeta) => void;
  /** The main caption (the Story box). */
  story: string;
  seen: string;
  /** What is said in the video, when Caption Studio read it. */
  transcript: () => string;
  postId: () => string | null;
  mediaId: string | null;
  online: boolean;
  toast: (m: string, tone?: "info" | "ok") => void;
}

const SEG = "inline-flex min-h-11 min-w-0 items-center justify-center rounded-full px-3 text-[13px] font-semibold transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const ON = "bg-card text-foreground shadow-[0_1px_3px_hsl(var(--foreground)/0.1)]";
const OFF = "text-muted-foreground [@media(hover:hover)]:hover:text-foreground";
const SELECT = "h-11 cursor-pointer rounded-full bg-secondary px-3 text-[13px] font-semibold text-foreground hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export const planOf = (m: MultiMeta | undefined, prefs: Prefs | null): CaptionPlan =>
  m?.mode && isPlanMode(m.mode) ? (m.mode === "custom" ? { mode: "custom", custom: m.custom || prefs?.plan.custom || "en" } : { mode: m.mode }) : (prefs?.plan ?? DEFAULT_PLAN);

export function useMultilingual(d: MultilingualDeps) {
  const ml = d.ml ?? emptyMulti();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [hearing, setHearing] = useState<"idle" | "hearing" | "done">("idle");
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [offers, setOffers] = useState<Record<string, { text: string; tags: string }>>({});
  const [tab, setTab] = useState("main");
  const heard = useRef("");
  const hearCtl = useRef<AbortController | null>(null);
  const writeCtl = useRef<AbortController | null>(null);
  /** The watch's ticket: the first versions call after it is free. */
  const ticket = useRef<{ t: string; ref: string } | null>(null);
  /** Set by the watch or the creator's own pick/plan change: the missing versions are written on their own once. */
  const armed = useRef(false);

  useEffect(() => {
    let live = true;
    api<Prefs>("/api/captions/prefs", { upsell: false })
      .then((p) => live && setPrefs(p))
      .catch(() => live && setPrefs({ plan: DEFAULT_PLAN, saved: false }));
    return () => {
      live = false;
    };
  }, []);

  const main = splitStory(d.story);
  // No probe answer (skipped, no AI on the plan, still hearing): the watch's caption is in the speaker's language.
  const textDet = main.text.trim() ? detectLanguage([{ text: main.text, origin: "text" }]) : null;
  const det: Detection | null = ml.det ?? (hearing !== "hearing" ? textDet : null);
  const lang = mainLanguage(det, ml.pick);
  const plan = planOf(ml, prefs);
  const langs = planVersions(plan, lang);
  const versions: Version[] = langs.map((l) => (l === lang ? { lang: l, text: main.text, tags: main.tags } : { lang: l, text: ml.versions[l]?.text ?? "", tags: ml.versions[l]?.tags ?? "" }));
  const missing = langs.filter((l) => l !== lang && !ml.versions[l]?.text.trim());
  const ask = needsPick(det, ml.pick);
  const many = versions.filter((v) => v.text.trim()).length > 1;

  const write = useCallback(
    async (o: { langs: string[]; regenerate?: string; auto?: boolean }) => {
      if (!main.text.trim() || !o.langs.length) return;
      writeCtl.current?.abort();
      const ctl = new AbortController();
      writeCtl.current = ctl;
      const which = o.regenerate ? [o.regenerate] : o.langs.filter((l) => l !== lang);
      setStatus((s) => ({ ...s, ...Object.fromEntries(which.map((l) => [l, "writing" as const])) }));
      const t = o.regenerate ? null : ticket.current;
      if (t) ticket.current = null;
      const keep = versions.filter((v) => v.text.trim() && (o.regenerate ? v.lang !== o.regenerate : !which.includes(v.lang))).map((v) => ({ lang: v.lang, text: v.text.slice(0, VERSION_MAX), tags: v.tags ?? "" }));
      const previous = o.regenerate ? ml.versions[o.regenerate]?.text ?? "" : "";
      const body = {
        action: o.regenerate ? "regenerate" : "generate",
        languages: o.regenerate ? [o.regenerate] : [lang, ...which],
        ...(o.regenerate ? { version: o.regenerate, ...(previous.trim() ? { previous } : {}) } : {}),
        ...(det?.script === "latin" ? { script: "latin" } : {}),
        story: main.text.slice(0, 12_000),
        ...(d.seen.trim() ? { seen: d.seen.slice(0, 1200) } : {}),
        ...((d.transcript() || heard.current).trim() ? { transcript: (d.transcript() || heard.current).slice(0, 12_000) } : {}),
        keep,
        auto: !!o.auto,
        // The ticket is bound to the draft the watch was for, even when the draft was saved since.
        ...(t ? { ticket: t.t, ...(t.ref ? { postId: t.ref } : {}) } : d.postId() ? { postId: d.postId() } : {}),
      };
      try {
        const r = await api<VersionsAnswer>("/api/ai/captions/multilingual", { method: "POST", json: body, signal: ctl.signal, upsell: !o.auto });
        if (ctl.signal.aborted) return;
        if (r.skipped || !r.versions?.length) {
          setStatus((s) => ({ ...s, ...Object.fromEntries(which.map((l) => [l, "failed" as const])) }));
          return;
        }
        const got = r.versions;
        d.setMl((m) => {
          let next = m;
          for (const v of got) {
            const out = takeVersion(next, v.lang, v.text, v.tags ?? "", false);
            if (out.offer) setOffers((x) => ({ ...x, [v.lang]: { text: v.text, tags: v.tags ?? "" } }));
            next = out.meta;
          }
          return next;
        });
        setStatus((s) => Object.fromEntries(Object.entries(s).filter(([k]) => !which.includes(k))));
      } catch (e) {
        if (ctl.signal.aborted) return;
        setStatus((s) => ({ ...s, ...Object.fromEntries(which.map((l) => [l, "failed" as const])) }));
        if (!o.auto) d.toast(e instanceof ApiError ? e.message : "The other caption didn't come back. Try again.", "info");
      } finally {
        if (writeCtl.current === ctl) writeCtl.current = null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [main.text, lang, JSON.stringify(versions), det?.script, d.seen],
  );

  // The missing versions are written once the caption is there and the language is known (or picked).
  useEffect(() => {
    if (!armed.current || ask || !missing.length || !main.text.trim() || !d.online) return;
    if (missing.some((l) => status[l])) return;
    armed.current = false;
    void write({ langs, auto: !!ticket.current });
  }, [ask, missing.join(","), main.text, d.online, status, write, langs]);

  /** A new file: what was known about the old one goes; the plan stays. */
  const reset = useCallback(() => {
    hearCtl.current?.abort();
    writeCtl.current?.abort();
    heard.current = "";
    ticket.current = null;
    armed.current = false;
    setHearing("idle");
    setStatus({});
    setOffers({});
    setTab("main");
    d.setMl((m) => ({ ...emptyMulti(), mode: m.mode, custom: m.custom }));
  }, [d]);

  /** Hears the first seconds of the file in the background. Any failure leaves the language to the creator. */
  const hear = useCallback(
    async (file: Blob) => {
      hearCtl.current?.abort();
      const ctl = new AbortController();
      hearCtl.current = ctl;
      setHearing("hearing");
      try {
        const clip = await probeAudio(file, ctl.signal);
        if (ctl.signal.aborted) return;
        if (!clip) return;
        const res = await fetch(`/api/ai/language?auto=1&duration=${clip.seconds.toFixed(1)}`, { method: "POST", body: clip.wav, headers: { "content-type": "audio/wav" }, credentials: "same-origin", signal: ctl.signal });
        const j = (await res.json().catch(() => ({}))) as LanguageAnswer;
        const got = res.ok ? parseDetection(j.detection) : null;
        if (ctl.signal.aborted || !got) return;
        heard.current = (j.heard ?? "").slice(0, 2000);
        d.setMl((m) => (m.pick ? m : { ...m, det: got }));
      } catch {
        /* the creator picks it */
      } finally {
        if (hearCtl.current === ctl) {
          hearCtl.current = null;
          setHearing("done");
        }
      }
    },
    [d],
  );

  /** A file on Outlly: what is already known about its language (a cache, a clipper transcript), and ours saved to it. */
  useEffect(() => {
    if (!d.mediaId) return;
    const id = d.mediaId;
    if (ml.det && ml.det.origin !== "text") {
      void api("/api/ai/language", { method: "POST", json: { mediaId: id, ...(ml.pick ? { pick: ml.pick } : { detection: ml.det, heard: heard.current }) }, upsell: false }).catch(() => {});
      return;
    }
    if (hearing === "hearing") return;
    let live = true;
    api<LanguageAnswer>("/api/ai/language", { method: "POST", json: { mediaId: id }, upsell: false })
      .then((r) => {
        const got = parseDetection(r.detection);
        if (!live || !got) return;
        heard.current = r.heard ?? heard.current;
        d.setMl((m) => (m.det || m.pick ? m : { ...m, det: got }));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.mediaId, ml.det?.language, ml.pick]);

  /** The watch's caption landed: the other version(s) follow on the watch's ticket. */
  const afterWatch = useCallback((ticketIn: string | null | undefined, ref: string) => {
    ticket.current = ticketIn ? { t: ticketIn, ref } : null;
    armed.current = true;
    setStatus({});
  }, []);

  const pick = (code: string) => {
    armed.current = true;
    d.setMl((m) => ({ ...m, pick: code, det: creatorDetection(code, m.det) }));
  };
  const choosePlan = (mode: PlanMode, custom?: string) => {
    armed.current = true;
    d.setMl((m) => ({ ...m, mode, custom: mode === "custom" ? custom || m.custom || plan.custom || "en" : m.custom }));
  };
  const saveDefault = async () => {
    try {
      const p = await api<Prefs>("/api/captions/prefs", { method: "PUT", json: plan.mode === "custom" ? { mode: plan.mode, custom: plan.custom ?? "en" } : { mode: plan.mode } });
      setPrefs(p);
      d.toast("Saved. New videos start this way.", "ok");
    } catch (e) {
      d.toast(e instanceof ApiError ? e.message : "Couldn't save that just now.", "info");
    }
  };
  const edit = (l: string, text: string) => d.setMl((m) => editVersion(m, l, text));
  const replace = (l: string) => {
    const o = offers[l];
    if (!o) return;
    d.setMl((m) => takeVersion(m, l, o.text, o.tags, true).meta);
    setOffers((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== l)));
  };
  const dismiss = (l: string) => setOffers((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== l)));
  const publish = (p: Platform, c: PublishChoice) => d.setMl((m) => ({ ...m, publish: { ...m.publish, [p]: c } }));
  const editCombined = (text: string) => d.setMl((m) => ({ ...m, combined: text.slice(0, VERSION_MAX * 2) }));

  const choiceFor = (p: Platform): PublishChoice => (many ? (ml.publish[p] ?? defaultChoice(p, plan, versions)) : "original");
  /** What a place is written from: the main caption, another version, or both combined (no model for the words). */
  const sourceOf = (p: Platform): Source => sourceFor(p, choiceFor(p), versions, { text: d.story.trim(), lang });
  /** The words a place's copy is keyed by, so a changed version writes the places that use it again. */
  const keyText = (p: Platform) => {
    const s = sourceOf(p);
    return s.combined ? combinedText(s.combined) : s.text;
  };
  /** A combined place: Pip's copy (title, note) with the combined caption in place of its words. */
  const dress = (c: PlatformCopy): PlatformCopy => {
    const s = sourceOf(c.platform);
    if (!s.combined) return c;
    const own = ml.combined.trim();
    const fits = own && platformLength(c.platform, own) <= captionRoom(c.platform);
    const text = fits ? own : s.combined.text;
    const tags = fits ? "" : s.combined.tags;
    const note = s.combined.why ?? c.note;
    return c.platform === "youtube" ? { ...c, description: text, hashtags: tags || c.hashtags, note } : { ...c, caption: text, hashtags: tags, note };
  };

  return { ml, det, lang, plan, langs, versions, missing, ask, many, hearing, status, offers, tab, setTab, prefs, write, reset, hear, afterWatch, pick, choosePlan, saveDefault, edit, replace, dismiss, publish, editCombined, choiceFor, sourceOf, keyText, dress };
}

export type Multilingual = ReturnType<typeof useMultilingual>;

/* ---------------- the pieces on Your caption ---------------- */

const CHOICES = CAPTION_LANGUAGES.map((l) => ({ code: l.code, name: l.name }));

function LanguageSelect({ value, onChange, label, exclude }: { value: string; onChange: (c: string) => void; label: string; exclude?: string }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className={SELECT}>
      {!value && <option value="">Pick a language</option>}
      {CHOICES.filter((c) => c.code !== exclude).map((c) => (
        <option key={c.code} value={c.code}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

/** "Detected: Telugu" with Change, or "Not sure what language this is" with a picker. */
export function LanguageBar({ m }: { m: Multilingual }) {
  const [open, setOpen] = useState(false);
  const label = m.ml.pick ? languageName(m.ml.pick) : detectionLabel(m.det);
  if (m.hearing === "hearing" && !m.det && !m.ml.pick) {
    return (
      <p className="mt-2 flex min-h-11 items-center gap-1.5 text-[13px] text-muted-foreground" role="status" data-testid="ml-language">
        <Languages className="h-3.5 w-3.5 motion-safe:animate-pulse" aria-hidden="true" />
        Listening for the language…
      </p>
    );
  }
  if (m.ask || open) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="ml-language">
        <p className="text-[13px] font-semibold">
          {m.ask ? (m.det?.status === "no_speech" ? "No clear speech. Which language is it in?" : "Not sure what language this is") : "Spoken language"}
        </p>
        <LanguageSelect
          value={m.ml.pick || (m.ask ? "" : m.lang)}
          label="Spoken language"
          onChange={(c) => {
            m.pick(c);
            setOpen(false);
          }}
        />
      </div>
    );
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="ml-language">
      <p className="text-[13px]">
        <span className="text-muted-foreground">{m.ml.pick ? "Language: " : "Detected: "}</span>
        <span className="font-semibold">{label || languageName(m.lang)}</span>
      </p>
      <Button type="button" variant="ghost" size="sm" className="min-h-11 rounded-full px-3" onClick={() => setOpen(true)} aria-label={`Change the spoken language, now ${label || languageName(m.lang)}`}>
        Change
      </Button>
    </div>
  );
}

/** Original / English / Bilingual / Custom, with the Custom language and Save as my default. */
export function PlanControl({ m }: { m: Multilingual }) {
  const cur = m.plan.mode;
  const savedSame = !!m.prefs?.saved && m.prefs.plan.mode === cur && (cur !== "custom" || m.prefs.plan.custom === m.plan.custom);
  return (
    <div className="mt-2" data-testid="ml-plan">
      <div role="radiogroup" aria-label="Caption languages" className="gseg grid grid-cols-4 gap-1 rounded-full bg-secondary/70 p-1 hairline">
        {PLAN_MODES.map((mode) => (
          <button key={mode} type="button" role="radio" aria-checked={cur === mode} onClick={() => m.choosePlan(mode)} className={cn(SEG, "px-1.5", cur === mode ? ON : OFF)}>
            <span className="truncate">{PLAN_LABEL[mode]}</span>
          </button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {cur === "custom" && <LanguageSelect value={m.plan.custom ?? "en"} label="Custom caption language" exclude={m.lang} onChange={(c) => m.choosePlan("custom", c)} />}
        {!savedSame && (
          <Button type="button" variant="subtle" size="sm" className="min-h-11 rounded-full px-3.5" onClick={() => void m.saveDefault()}>
            Save as my default
          </Button>
        )}
      </div>
    </div>
  );
}

/** One tab per version, then Both. The main version's tab is the caption box itself. */
export function VersionTabs({ m }: { m: Multilingual }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  if (m.langs.length < 2) return null;
  const ids = [...m.langs.map((l) => (l === m.lang ? "main" : l)), "both"];
  const name = (id: string) => (id === "main" ? languageName(m.lang) : id === "both" ? "Both" : languageName(id));
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const n = ids.length;
    const j = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + n) % n;
    m.setTab(ids[j]!);
    refs.current[j]?.focus();
  };
  const tab = ids.includes(m.tab) ? m.tab : "main";
  return (
    <div role="tablist" aria-label="Caption versions" className="gseg mt-3 flex gap-1 overflow-x-auto rounded-full bg-secondary/70 p-1 hairline" data-testid="ml-tabs">
      {ids.map((id, i) => (
        <button
          key={id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`ml-tab-${id}`}
          aria-selected={tab === id}
          tabIndex={tab === id ? 0 : -1}
          onClick={() => m.setTab(id)}
          onKeyDown={(e) => onKey(e, i)}
          className={cn(SEG, "flex-1", tab === id ? ON : OFF)}
        >
          <span className="truncate">{name(id)}</span>
          {id !== "main" && id !== "both" && m.status[id] === "writing" && <span className="sr-only"> (writing)</span>}
        </button>
      ))}
    </div>
  );
}

function CopyButton({ text, what }: { text: string; what: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="min-h-11 rounded-full px-3.5"
      disabled={!text.trim()}
      aria-label={`Copy the ${what} caption`}
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(
          () => (setDone(true), setTimeout(() => setDone(false), 1500)),
          () => {},
        )
      }
    >
      {done ? <Check className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />}
      {done ? "Copied" : "Copy"}
    </Button>
  );
}

/** Another version's tab: its own words, Regenerate, Copy; a new one over the creator's edit is offered, never written in. */
export function VersionPanel({ m, lang }: { m: Multilingual; lang: string }) {
  const v = m.ml.versions[lang];
  const name = languageName(lang);
  const st = m.status[lang];
  const offer = m.offers[lang];
  const text = v?.text ?? "";
  const full = [text, v?.tags ?? ""].filter((s) => s.trim()).join("\n\n");
  return (
    <div role="tabpanel" aria-labelledby={`ml-tab-${lang}`} data-testid={`ml-panel-${lang}`}>
      <Textarea
        aria-label={`${name} caption`}
        rows={6}
        value={text}
        maxLength={VERSION_MAX}
        onChange={(e) => m.edit(lang, e.target.value)}
        placeholder={st === "writing" ? `Writing the ${name} caption…` : `The ${name} caption appears here.`}
        aria-busy={st === "writing" ? true : undefined}
        className="min-h-[148px] text-[15px]"
      />
      {v?.tags?.trim() && <p className="mt-1.5 break-words text-xs text-muted-foreground">{v.tags}</p>}
      <p className="mt-1 text-xs text-muted-foreground" role="status" aria-live="polite">
        {st === "writing" ? `Writing the ${name} caption. You can type here while it works.` : st === "failed" ? `The ${name} caption didn't come out right.` : v?.edited ? "Your edit is kept." : ""}
      </p>
      {offer && (
        <div className="mt-2 rounded-2xl bg-secondary/60 p-3 hairline">
          <p className="text-[13px] font-semibold">A new {name} caption is ready</p>
          <p className="mt-1 whitespace-pre-wrap text-[13px] text-muted-foreground">{offer.text}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="button" variant="lime" size="sm" className="min-h-11 rounded-full px-4" onClick={() => m.replace(lang)}>
              Replace mine
            </Button>
            <Button type="button" variant="ghost" size="sm" className="min-h-11 rounded-full px-3.5" onClick={() => m.dismiss(lang)}>
              Keep mine
            </Button>
          </div>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {text.trim() ? (
          <Button type="button" variant="ghost" size="sm" className="min-h-11 rounded-full px-3.5" disabled={st === "writing" || !m.versions[0]?.text.trim()} onClick={() => void m.write({ langs: m.langs, regenerate: lang })}>
            <RotateCcw className={cn("mr-1.5 h-3.5 w-3.5", st === "writing" && "motion-safe:animate-spin")} aria-hidden="true" />
            {st === "writing" ? "Writing…" : "Regenerate"}
          </Button>
        ) : (
          <Button type="button" variant="lime" size="sm" className="min-h-11 rounded-full px-4" disabled={st === "writing" || !m.versions[0]?.text.trim()} onClick={() => void m.write({ langs: m.langs })}>
            {st === "failed" ? "Retry" : st === "writing" ? "Writing…" : `Write the ${name} caption`}
          </Button>
        )}
        <CopyButton text={full} what={name} />
      </div>
    </div>
  );
}

/** Both versions in one caption, as Instagram would take it; editable and copyable. */
export function CombinedPanel({ m }: { m: Multilingual }) {
  const c = combine(m.versions, "instagram");
  const auto = combinedText(c);
  const value = m.ml.combined || auto;
  return (
    <div role="tabpanel" aria-labelledby="ml-tab-both" data-testid="ml-panel-both">
      <Textarea aria-label="Combined caption" rows={8} value={value} maxLength={VERSION_MAX * 2} onChange={(e) => m.editCombined(e.target.value === auto ? "" : e.target.value)} placeholder="Both captions appear here once they are written." className="min-h-[180px] text-[15px]" />
      <p className="mt-1 text-xs text-muted-foreground">{m.many ? (c.why ?? "Places set to Both publish this, fitted to each one's limit.") : "Write the other version first."}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <CopyButton text={value} what="combined" />
        {m.ml.combined && (
          <Button type="button" variant="ghost" size="sm" className="min-h-11 rounded-full px-3.5" onClick={() => m.editCombined("")}>
            Reset
          </Button>
        )}
      </div>
    </div>
  );
}

/** The panel shown instead of the main caption box, or null on the main tab. */
export function versionAlt(m: Multilingual) {
  if (m.langs.length < 2 || m.tab === "main") return null;
  if (m.tab === "both") return <CombinedPanel m={m} />;
  return m.langs.includes(m.tab) ? <VersionPanel m={m} lang={m.tab} /> : null;
}

/** On a platform's editor: which version it is written from (Telugu / English / Both). */
export function PublishPick({ m, platform }: { m: Multilingual; platform: Platform }) {
  if (!m.many) return null;
  const others = m.versions.filter((v) => v.lang !== m.lang && v.text.trim());
  const opts: { id: PublishChoice; label: string }[] = [
    { id: "original", label: languageName(m.lang) },
    ...others.map((v) => ({ id: (v.lang === "en" ? "english" : v.lang) as PublishChoice, label: languageName(v.lang) })),
    { id: "combined", label: "Both" },
  ];
  const cur = m.choiceFor(platform);
  const src = m.sourceOf(platform);
  const name = PLATFORM_META[platform].name;
  return (
    <div className="mb-3" data-testid="ml-publish">
      <p className="mb-1.5 text-xs font-semibold text-muted-foreground" aria-hidden="true">
        Publish
      </p>
      <div role="radiogroup" aria-label={`Publish on ${name}`} className="gseg flex gap-1 rounded-full bg-secondary/70 p-1 hairline">
        {opts.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={cur === o.id} onClick={() => m.publish(platform, o.id)} className={cn(SEG, "flex-1", cur === o.id ? ON : OFF)}>
            <span className="truncate">{o.label}</span>
          </button>
        ))}
      </div>
      {cur === "combined" && src.combined?.why && <p className="mt-1.5 text-xs text-muted-foreground">{src.combined.why}</p>}
    </div>
  );
}
