"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, ExternalLink, FileText, ImagePlus, Plus, Send, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Counter, Input, Label, Textarea } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useToast } from "@/components/shared/Toast";
import { cleanFaqs, listToText, majorToMinor, minorToMajor, textToList, textToToc, tocToText } from "@/components/admin/store/form";
import { api } from "@/lib/client/api";
import { COVER_MAX_BYTES, FILE_MAX_BYTES, PREVIEW_IMAGE_MAX_BYTES, fmtSize, money, type Faq } from "@/lib/store/core";
import type { SellerProductView } from "@/lib/marketplace/views";
import { CARD, ListingBadge } from "./bits";

/*
 * R1597 the seller's product editor: Part 1's fields and checks, seller-scoped through /api/sell. Saving or a new
 * file sends an approved product back to review; it is on sale only when approved, payout setup is done and
 * buying is switched on.
 */

type Draft = { title: string; slug: string; subtitle: string; headline: string; summary: string; description: string; price: string; promo: string; benefits: string; outcomes: string; audience: string; problems: string; toc: string; faqs: Faq[]; terms: string; seoTitle: string; seoDescription: string };

const fromView = (p: SellerProductView): Draft => ({
  title: p.title, slug: p.listing.slug, subtitle: p.subtitle, headline: p.headline, summary: p.summary, description: p.description,
  price: minorToMajor(p.priceMinor), promo: minorToMajor(p.promoPriceMinor),
  benefits: listToText(p.benefits), outcomes: listToText(p.outcomes), audience: listToText(p.audience), problems: listToText(p.problems),
  toc: tocToText(p.toc), faqs: p.faqs, terms: p.terms, seoTitle: p.seoTitle, seoDescription: p.seoDescription,
});

export function SellerProductEditor({ initial, handle }: { initial: SellerProductView; handle: string }) {
  const router = useRouter();
  const toast = useToast();
  const [p, setP] = useState(initial);
  const [d, setD] = useState<Draft>(() => fromView(initial));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [archiving, setArchiving] = useState(false);
  const [appeal, setAppeal] = useState("");
  const dirty = useMemo(() => JSON.stringify(d) !== JSON.stringify(fromView(p)), [d, p]);
  const locked = p.status === "archived" || p.listing.moderation === "taken_down";
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const fresh = (next: SellerProductView) => {
    setP(next);
    setD(fromView(next));
  };

  async function run<T>(key: string, job: () => Promise<T>): Promise<T | null> {
    setBusy(key);
    setError("");
    try {
      return await job();
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      toast(msg, "error");
      return null;
    } finally {
      setBusy("");
    }
  }

  async function save(quiet = false): Promise<boolean> {
    const priceMinor = majorToMinor(d.price);
    const promo = d.promo.trim() ? majorToMinor(d.promo) : null;
    const bad = priceMinor === null ? "Type the price as a number, like 499 or 499.50." : d.promo.trim() && promo === null ? "Type the offer price as a number, or leave it empty." : "";
    if (bad) {
      setError(bad);
      toast(bad, "error");
      return false;
    }
    const body = {
      title: d.title, slug: d.slug, subtitle: d.subtitle, headline: d.headline, summary: d.summary, description: d.description, priceMinor, promoPriceMinor: promo,
      benefits: textToList(d.benefits), outcomes: textToList(d.outcomes), audience: textToList(d.audience, 10), problems: textToList(d.problems, 10),
      toc: textToToc(d.toc), faqs: cleanFaqs(d.faqs), terms: d.terms, seoTitle: d.seoTitle, seoDescription: d.seoDescription, previewPages: p.previewPages,
    };
    const r = await run("save", () => api<{ product: SellerProductView }>(`/api/sell/products/${p.id}`, { method: "PUT", json: body }));
    if (!r) return false;
    const backToReview = p.listing.moderation === "approved" && r.product.listing.moderation === "pending";
    fresh(r.product);
    if (!quiet) toast(backToReview ? "Saved. The changes go back to review before buyers see them." : "Saved.", "ok");
    router.refresh();
    return true;
  }

  async function act(action: "submit" | "archive" | "appeal") {
    if (action === "submit" && dirty && !(await save(true))) return;
    const r = await run(action, () => api<{ product: SellerProductView; message: string }>(`/api/sell/products/${p.id}/action`, { method: "POST", json: { action, details: action === "appeal" ? appeal : "" } }));
    if (!r) return;
    toast(r.message, "ok");
    fresh(r.product);
    if (action === "appeal") setAppeal("");
    router.refresh();
  }

  async function upload(kind: "file" | "cover" | "image", file: File) {
    const max = kind === "file" ? FILE_MAX_BYTES : kind === "cover" ? COVER_MAX_BYTES : PREVIEW_IMAGE_MAX_BYTES;
    if (file.size > max) return void toast(`That file is over ${fmtSize(max)}.`, "error");
    const form = new FormData();
    form.append("file", file);
    if (kind === "image") form.append("label", file.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 80));
    const r = await run(kind, () => api<{ product: SellerProductView }>(`/api/sell/products/${p.id}/upload?kind=${kind}`, { method: "POST", body: form }));
    if (!r) return;
    setP(r.product);
    toast(kind === "file" ? `Version ${r.product.file?.version ?? ""} uploaded and checked.` : "Uploaded.", "ok");
  }

  async function removeSample(previewId: string) {
    const r = await run(`rm:${previewId}`, () => api<{ product: SellerProductView }>(`/api/sell/products/${p.id}/upload?previewId=${encodeURIComponent(previewId)}`, { method: "DELETE" }));
    if (r) setP(r.product);
  }

  const canSubmit = (p.listing.moderation === "draft" || p.listing.moderation === "rejected") && !locked;
  const canAppeal = p.listing.moderation === "rejected" || p.listing.moderation === "taken_down";

  return (
    <div className="mt-6 grid gap-5 pb-24 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <div className="grid min-w-0 gap-5">
        <section className={CARD} aria-labelledby="se-page">
          <h2 id="se-page" className="text-[15px] font-semibold">The page</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">Write only what the PDF really contains. Claims of guaranteed income or results are refused in review.</p>
          <fieldset disabled={locked} className="mt-4 grid gap-4">
            <Field id="se-title" label="Title" value={d.title} max={120} onChange={(v) => set("title", v)} />
            <div className="grid gap-1.5">
              <Label htmlFor="se-slug">Link</Label>
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[13px] text-muted-foreground">/store/{handle}/</span>
                <Input id="se-slug" value={d.slug} maxLength={60} onChange={(e) => set("slug", e.target.value.toLowerCase())} />
              </div>
            </div>
            <Field id="se-headline" label="Headline (the big line at the top)" value={d.headline} max={140} onChange={(v) => set("headline", v)} />
            <Field id="se-subtitle" label="Subtitle (the value in one sentence)" value={d.subtitle} max={160} onChange={(v) => set("subtitle", v)} />
            <Field id="se-summary" label="Short description" value={d.summary} max={300} rows={3} onChange={(v) => set("summary", v)} />
            <Field id="se-desc" label="Long description (a blank line starts a new paragraph)" value={d.description} max={8000} rows={8} onChange={(v) => set("description", v)} />
          </fieldset>
        </section>

        <section className={CARD} aria-labelledby="se-price">
          <h2 id="se-price" className="text-[15px] font-semibold">Price (INR)</h2>
          <fieldset disabled={locked} className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="se-p">Price in ₹</Label>
              <Input id="se-p" inputMode="decimal" value={d.price} onChange={(e) => set("price", e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="se-promo">Offer price in ₹ (optional)</Label>
              <Input id="se-promo" inputMode="decimal" value={d.promo} placeholder="Leave empty for none" onChange={(e) => set("promo", e.target.value)} />
            </div>
          </fieldset>
        </section>

        <section className={CARD} aria-labelledby="se-sell">
          <h2 id="se-sell" className="text-[15px] font-semibold">What it gives the buyer</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">One per line.</p>
          <fieldset disabled={locked} className="mt-4 grid gap-4 md:grid-cols-2">
            <Field id="se-benefits" label="What you'll get" value={d.benefits} rows={6} onChange={(v) => set("benefits", v)} />
            <Field id="se-outcomes" label="What you'll be able to do" value={d.outcomes} rows={6} onChange={(v) => set("outcomes", v)} />
            <Field id="se-audience" label="Who this is for" value={d.audience} rows={5} onChange={(v) => set("audience", v)} />
            <Field id="se-problems" label="Problems it helps with" value={d.problems} rows={5} onChange={(v) => set("problems", v)} />
          </fieldset>
        </section>

        <section className={CARD} aria-labelledby="se-inside">
          <h2 id="se-inside" className="text-[15px] font-semibold">What&apos;s inside</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">One section per line, &quot;Title | page&quot;. Lines starting with &quot;-&quot; are topics inside the section above.</p>
          <fieldset disabled={locked} className="mt-4 grid gap-4">
            <Field id="se-toc" label="Table of contents" value={d.toc} rows={8} onChange={(v) => set("toc", v)} />
          </fieldset>
        </section>

        <section className={CARD} aria-labelledby="se-faq">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="se-faq" className="text-[15px] font-semibold">Questions about this product</h2>
            <Button type="button" size="sm" variant="outline" disabled={locked || d.faqs.length >= 15} onClick={() => set("faqs", [...d.faqs, { q: "", a: "" }])}>
              <Plus className="h-4 w-4" aria-hidden /> Add question
            </Button>
          </div>
          <fieldset disabled={locked} className="mt-4 grid gap-3">
            {d.faqs.length === 0 && <p className="text-[13px] text-muted-foreground">Delivery, account and refund questions are on every page already.</p>}
            {d.faqs.map((f, i) => (
              <div key={i} className="grid gap-2 rounded-2xl bg-secondary/40 p-3">
                <div className="flex items-start gap-2">
                  <Input aria-label={`Question ${i + 1}`} value={f.q} maxLength={200} placeholder="Question" onChange={(e) => set("faqs", d.faqs.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))} />
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove question ${i + 1}`} onClick={() => set("faqs", d.faqs.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
                <Textarea aria-label={`Answer ${i + 1}`} value={f.a} maxLength={1200} rows={3} placeholder="Answer" onChange={(e) => set("faqs", d.faqs.map((x, j) => (j === i ? { ...x, a: e.target.value } : x)))} />
              </div>
            ))}
          </fieldset>
        </section>

        <section className={CARD} aria-labelledby="se-terms">
          <h2 id="se-terms" className="text-[15px] font-semibold">Terms and search</h2>
          <fieldset disabled={locked} className="mt-4 grid gap-4">
            <Field id="se-t" label="Product terms (optional)" value={d.terms} max={3000} rows={4} onChange={(v) => set("terms", v)} />
            <Field id="se-seo-t" label="Search title" value={d.seoTitle} max={70} onChange={(v) => set("seoTitle", v)} />
            <Field id="se-seo-d" label="Search description" value={d.seoDescription} max={170} rows={2} onChange={(v) => set("seoDescription", v)} />
          </fieldset>
        </section>
      </div>

      <div className="grid min-w-0 gap-5 lg:sticky lg:top-4">
        <section className={CARD} aria-labelledby="se-status">
          <div className="flex items-center justify-between gap-2">
            <h2 id="se-status" className="text-[15px] font-semibold">{p.onSale ? "On sale" : "Not on sale"}</h2>
            <ListingBadge listing={p.listing} />
          </div>
          <div className="mt-3 grid gap-3 text-[13.5px]">
            <p>{money(p.promoPriceMinor ?? p.priceMinor, "INR")} one-time</p>
            {p.listing.note && (
              <p className="rounded-2xl bg-secondary/40 p-3">
                <span className="font-semibold">Note from Outlly review: </span>
                {p.listing.note}
              </p>
            )}
            {canSubmit && p.submitProblems.length > 0 && (
              <div className="rounded-2xl bg-secondary/40 p-3">
                <p className="font-semibold">Before you can send it for review</p>
                <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                  {p.submitProblems.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            )}
            {p.listing.moderation === "pending" && <p className="text-muted-foreground">Outlly is reviewing it. You can keep editing.</p>}
            <div className="flex flex-wrap gap-2">
              {canSubmit && (
                <Button type="button" variant="lime" disabled={!!busy || p.submitProblems.length > 0} onClick={() => void act("submit")}>
                  <Send className="h-4 w-4" aria-hidden /> {busy === "submit" ? "Sending…" : "Send for review"}
                </Button>
              )}
              {p.onSale && (
                <Button asChild variant="outline">
                  <a href={p.publicUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-4 w-4" aria-hidden /> Open the page
                  </a>
                </Button>
              )}
              {p.status !== "archived" && (
                <Button type="button" size="sm" variant="danger" disabled={!!busy} onClick={() => setArchiving(true)}>
                  <Archive className="h-4 w-4" aria-hidden /> Archive
                </Button>
              )}
            </div>
            {canAppeal && (
              <div className="grid gap-2 border-t border-foreground/10 pt-3">
                <Label htmlFor="se-appeal">Appeal this decision</Label>
                <Textarea id="se-appeal" rows={3} maxLength={4000} value={appeal} onChange={(e) => setAppeal(e.target.value)} placeholder="Explain why the decision should change." />
                <Button type="button" variant="outline" disabled={!!busy || appeal.trim().length < 20} onClick={() => void act("appeal")}>
                  {busy === "appeal" ? "Sending…" : "Send appeal"}
                </Button>
              </div>
            )}
          </div>
        </section>

        <section className={CARD} aria-labelledby="se-file">
          <h2 id="se-file" className="text-[15px] font-semibold">The PDF</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">Up to {fmtSize(FILE_MAX_BYTES)}. Buyers keep the version they bought.</p>
          <div className="mt-3 grid gap-3 text-[13.5px]">
            {p.file ? (
              <p>
                <FileText className="mr-1.5 inline h-4 w-4" aria-hidden />
                <span className="font-semibold [overflow-wrap:anywhere]">{p.file.fileName}</span>
                <span className="block text-muted-foreground">
                  Version {p.file.version} · {p.file.pageCount} pages · {fmtSize(p.file.sizeBytes)}
                </span>
              </p>
            ) : (
              <p className="text-muted-foreground">No PDF yet.</p>
            )}
            <Picker accept="application/pdf,.pdf" disabled={locked || !!busy} label={busy === "file" ? "Checking the PDF…" : p.file ? "Upload a new version" : "Upload the PDF"} onPick={(f) => void upload("file", f)} />
          </div>
        </section>

        <section className={CARD} aria-labelledby="se-cover">
          <h2 id="se-cover" className="text-[15px] font-semibold">Cover</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">PNG, JPG or WebP up to {fmtSize(COVER_MAX_BYTES)}. A 3:4 portrait looks best.</p>
          <div className="mt-3 grid gap-3">
            {p.coverUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.coverUrl} alt={`Cover of ${p.title}`} className="aspect-[3/4] w-40 rounded-xl bg-secondary object-cover" />
            )}
            <Picker accept="image/png,image/jpeg,image/webp" disabled={locked || !!busy} label={busy === "cover" ? "Uploading…" : p.coverUrl ? "Replace the cover" : "Upload a cover"} onPick={(f) => void upload("cover", f)} />
          </div>
        </section>

        <section className={CARD} aria-labelledby="se-samples">
          <h2 id="se-samples" className="text-[15px] font-semibold">Sample pictures</h2>
          <p className="mt-1 text-[13px] text-muted-foreground">What visitors see before buying.</p>
          <div className="mt-3 grid gap-3 text-[13.5px]">
            {p.previews.map((s) => (
              <div key={s.id} className="flex items-center gap-3 rounded-2xl bg-secondary/40 p-2.5">
                {s.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={s.url} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
                ) : (
                  <FileText className="h-6 w-6 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{s.label || "Sample"}</span>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${s.label || "sample"}`} disabled={locked || !!busy} onClick={() => void removeSample(s.id)}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            ))}
            <Picker accept="image/png,image/jpeg,image/webp" icon="image" disabled={locked || !!busy} label={busy === "image" ? "Uploading…" : "Add a sample picture"} onPick={(f) => void upload("image", f)} />
          </div>
        </section>
      </div>

      {(dirty || error) && !locked && (
        <div className="sticky bottom-4 z-10 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[24px] bg-card p-3 shadow-lg hairline">
            <p role="status" className={error ? "text-[13.5px] text-[hsl(0_72%_38%)] dark:text-destructive" : "text-[13.5px] text-muted-foreground"}>
              {error || (p.listing.moderation === "approved" ? "Unsaved changes. Saving sends the product back to review." : "Unsaved changes.")}
            </p>
            <div className="flex gap-2">
              {dirty && (
                <Button type="button" variant="ghost" disabled={!!busy} onClick={() => (setD(fromView(p)), setError(""))}>
                  Discard
                </Button>
              )}
              <Button type="button" variant="lime" disabled={!!busy || !dirty} onClick={() => void save()}>
                {busy === "save" ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        title="Archive this product?"
        body="It comes off sale and can't be edited again. Buyers keep their downloads."
        confirmLabel="Archive"
        busy={busy === "archive"}
        onConfirm={() => void act("archive").then(() => setArchiving(false))}
      />
    </div>
  );
}

function Field({ id, label, value, onChange, max, rows }: { id: string; label: string; value: string; onChange: (v: string) => void; max?: number; rows?: number }) {
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        {max && <Counter value={value.length} max={max} />}
      </div>
      {rows ? <Textarea id={id} value={value} rows={rows} maxLength={max} onChange={(e) => onChange(e.target.value)} /> : <Input id={id} value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

function Picker({ accept, label, disabled, onPick, icon = "file" }: { accept: string; label: string; disabled?: boolean; onPick: (f: File) => void; icon?: "file" | "image" }) {
  const ref = useRef<HTMLInputElement>(null);
  const Icon = icon === "image" ? ImagePlus : Upload;
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept={accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onPick(f);
        }}
      />
      <Button type="button" variant="outline" disabled={disabled} onClick={() => ref.current?.click()}>
        <Icon className="h-4 w-4" aria-hidden /> {label}
      </Button>
    </>
  );
}
