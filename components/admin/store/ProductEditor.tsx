"use client";
import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Copy, Eye, FileText, ImagePlus, Plus, ReceiptText, RefreshCw, Sparkles, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Counter, Input, Label, Textarea } from "@/components/ui/field";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { Card, CardTitle, fmtDate } from "@/components/admin/ui";
import { adminApi } from "@/lib/client/admin-api";
import { COVER_MAX_BYTES, FILE_MAX_BYTES, PREVIEW_IMAGE_MAX_BYTES, STORE_CURRENCIES, fmtSize, money, type AdminProductView, type Faq, type StoreCurrency } from "@/lib/store/core";
import type { ProductDraft } from "@/lib/store/ai";
import { ProductBadge } from "./bits";
import { cleanFaqs, listToText, majorToMinor, minorToMajor, pagesToText, textToList, textToPages, textToToc, tocToText } from "./form";

type Draft = {
  title: string; slug: string; subtitle: string; headline: string; summary: string; description: string;
  currency: StoreCurrency; price: string; promo: string;
  benefits: string; outcomes: string; audience: string; problems: string; toc: string; faqs: Faq[];
  terms: string; seoTitle: string; seoDescription: string; pages: string;
};

const fromView = (p: AdminProductView): Draft => ({
  title: p.title, slug: p.slug, subtitle: p.subtitle, headline: p.headline, summary: p.summary, description: p.description,
  currency: p.currency, price: minorToMajor(p.priceMinor), promo: minorToMajor(p.promoPriceMinor),
  benefits: listToText(p.benefits), outcomes: listToText(p.outcomes), audience: listToText(p.audience), problems: listToText(p.problems),
  toc: tocToText(p.toc), faqs: p.faqs, terms: p.terms, seoTitle: p.seoTitle, seoDescription: p.seoDescription, pages: pagesToText(p.previewPages),
});

function toInput(d: Draft): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const priceMinor = majorToMinor(d.price);
  if (priceMinor === null) return { ok: false, error: "Type the price as a number, like 499 or 499.50." };
  const promo = d.promo.trim() ? majorToMinor(d.promo) : null;
  if (d.promo.trim() && promo === null) return { ok: false, error: "Type the promotional price as a number, or leave it empty." };
  return {
    ok: true,
    body: {
      title: d.title, slug: d.slug, subtitle: d.subtitle, headline: d.headline, summary: d.summary, description: d.description,
      currency: d.currency, priceMinor, promoPriceMinor: promo,
      benefits: textToList(d.benefits), outcomes: textToList(d.outcomes), audience: textToList(d.audience, 10), problems: textToList(d.problems, 10),
      toc: textToToc(d.toc), faqs: cleanFaqs(d.faqs), terms: d.terms, seoTitle: d.seoTitle, seoDescription: d.seoDescription, previewPages: textToPages(d.pages),
    },
  };
}

const SELECT = "h-11 w-full rounded-2xl border border-border/60 bg-secondary/50 px-3 text-[14px]";

/** R1594 one product: every field of its page, its files and samples, an AI draft from the PDF, and its lifecycle. */
export function ProductEditor({ initial, storeOn }: { initial: AdminProductView; storeOn: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [p, setP] = useState(initial);
  const [d, setD] = useState<Draft>(() => fromView(initial));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [ai, setAi] = useState<ProductDraft | null>(null);
  const [archiving, setArchiving] = useState(false);
  const dirty = useMemo(() => JSON.stringify(d) !== JSON.stringify(fromView(p)), [d, p]);
  const locked = p.status === "archived";
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const fresh = (next: AdminProductView) => {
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
    const input = toInput(d);
    if (!input.ok) {
      setError(input.error);
      toast(input.error, "error");
      return false;
    }
    const r = await run("save", () => adminApi<{ product: AdminProductView }>(`/api/admin/store/products/${p.id}`, { method: "PUT", json: input.body }));
    if (!r) return false;
    fresh(r.product);
    if (!quiet) toast("Saved.", "ok");
    router.refresh();
    return true;
  }

  async function act(action: "publish" | "unpublish" | "archive" | "duplicate" | "sync") {
    if (dirty && action !== "duplicate" && action !== "archive" && !(await save(true))) return;
    const r = await run(action, () => adminApi<{ product: AdminProductView; message: string }>(`/api/admin/store/products/${p.id}/action`, { method: "POST", json: { action } }));
    if (!r) return;
    toast(r.message, "ok");
    if (action === "duplicate") return void router.push(`/admin/store/${r.product.id}`);
    fresh(r.product);
    router.refresh();
  }

  async function preview() {
    if (p.status === "published" && storeOn && !dirty) return void window.open(p.url, "_blank", "noopener");
    if (dirty && !(await save(true))) return;
    const r = await run("preview", () => adminApi<{ url: string }>(`/api/admin/store/products/${p.id}/action`, { method: "POST", json: { action: "preview_link" } }));
    if (r) window.open(r.url, "_blank", "noopener");
  }

  async function upload(kind: "file" | "cover" | "previews", file: File, label = "") {
    const max = kind === "file" ? FILE_MAX_BYTES : kind === "cover" ? COVER_MAX_BYTES : PREVIEW_IMAGE_MAX_BYTES;
    if (file.size > max) return void toast(`That file is over ${fmtSize(max)}.`, "error");
    const form = new FormData();
    form.append("file", file);
    if (label) form.append("label", label);
    const r = await run(kind, () => adminApi<{ product: AdminProductView }>(`/api/admin/store/products/${p.id}/${kind}`, { method: "POST", body: form }));
    if (!r) return;
    // Keep what is being typed: only the server-owned parts of the product change on an upload.
    setP(r.product);
    toast(kind === "file" ? `Version ${r.product.file?.version ?? ""} uploaded and checked.` : "Uploaded.", "ok");
  }

  async function rebuildSample() {
    if (dirty && !(await save(true))) return;
    const r = await run("sample", () => adminApi<{ product: AdminProductView }>(`/api/admin/store/products/${p.id}/previews?rebuild=1`, { method: "POST" }));
    if (r) {
      setP(r.product);
      toast("Sample PDF rebuilt.", "ok");
    }
  }

  async function removeSample(previewId: string) {
    const r = await run(`rm:${previewId}`, () => adminApi<{ product: AdminProductView }>(`/api/admin/store/products/${p.id}/previews?previewId=${encodeURIComponent(previewId)}`, { method: "DELETE" }));
    if (r) setP(r.product);
  }

  async function draft() {
    const r = await run("ai", () => adminApi<{ draft: ProductDraft }>(`/api/admin/store/products/${p.id}/draft`, { method: "POST" }));
    if (r) setAi(r.draft);
  }

  return (
    <div className="grid gap-5 pb-24 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <div className="grid min-w-0 gap-5">
        <Card aria-labelledby="pe-basics">
          <CardTitle
            hint="Write only what the PDF really contains."
            action={
              <Button type="button" variant="outline" disabled={!p.file || !!busy || locked} onClick={() => void draft()}>
                <Sparkles className="h-4 w-4" aria-hidden /> {busy === "ai" ? "Reading the PDF..." : "Generate with AI"}
              </Button>
            }
          >
            <span id="pe-basics">The page</span>
          </CardTitle>
          <fieldset disabled={locked} className="grid gap-4">
            <Field id="pe-title" label="Title" value={d.title} max={120} onChange={(v) => set("title", v)} />
            <div className="grid gap-1.5">
              <Label htmlFor="pe-slug">Link</Label>
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[13px] text-muted-foreground">outlly.com/store/</span>
                <Input id="pe-slug" value={d.slug} maxLength={60} onChange={(e) => set("slug", e.target.value.toLowerCase())} />
              </div>
            </div>
            <Field id="pe-headline" label="Headline (the big line at the top)" value={d.headline} max={140} onChange={(v) => set("headline", v)} />
            <Field id="pe-subtitle" label="Subtitle (the value in one sentence)" value={d.subtitle} max={160} onChange={(v) => set("subtitle", v)} />
            <Field id="pe-summary" label="Short description" value={d.summary} max={300} rows={3} onChange={(v) => set("summary", v)} />
            <Field id="pe-desc" label="Long description (a blank line starts a new paragraph)" value={d.description} max={8000} rows={8} onChange={(v) => set("description", v)} />
          </fieldset>
        </Card>

        <Card aria-labelledby="pe-price">
          <CardTitle hint="One-time payment. Dodo Payments adds and shows any tax at checkout.">
            <span id="pe-price">Price</span>
          </CardTitle>
          <fieldset disabled={locked} className="grid gap-4 sm:grid-cols-[8rem_1fr_1fr]">
            <div className="grid gap-1.5">
              <Label htmlFor="pe-cur">Currency</Label>
              <select id="pe-cur" value={d.currency} onChange={(e) => set("currency", e.target.value as StoreCurrency)} className={SELECT}>
                {STORE_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pe-p">Price</Label>
              <Input id="pe-p" inputMode="decimal" value={d.price} onChange={(e) => set("price", e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="pe-promo">Promotional price (optional)</Label>
              <Input id="pe-promo" inputMode="decimal" value={d.promo} placeholder="Leave empty for none" onChange={(e) => set("promo", e.target.value)} />
            </div>
          </fieldset>
        </Card>

        <Card aria-labelledby="pe-sell">
          <CardTitle hint="One per line.">
            <span id="pe-sell">What it gives the buyer</span>
          </CardTitle>
          <fieldset disabled={locked} className="grid gap-4 md:grid-cols-2">
            <Field id="pe-benefits" label="What you'll get" value={d.benefits} rows={6} onChange={(v) => set("benefits", v)} />
            <Field id="pe-outcomes" label="What you'll be able to do" value={d.outcomes} rows={6} onChange={(v) => set("outcomes", v)} />
            <Field id="pe-audience" label="Who this is for" value={d.audience} rows={5} onChange={(v) => set("audience", v)} />
            <Field id="pe-problems" label="Problems it helps with" value={d.problems} rows={5} onChange={(v) => set("problems", v)} />
          </fieldset>
        </Card>

        <Card aria-labelledby="pe-inside">
          <CardTitle hint='One section per line, "Title | page". Lines starting with "-" are topics inside the section above.'>
            <span id="pe-inside">What's inside</span>
          </CardTitle>
          <fieldset disabled={locked} className="grid gap-4">
            <Field id="pe-toc" label="Table of contents" value={d.toc} rows={10} onChange={(v) => set("toc", v)} />
            <div className="grid gap-1.5">
              <Label htmlFor="pe-pages">Free sample pages (up to 10, like 1-3, 7)</Label>
              <Input id="pe-pages" value={d.pages} onChange={(e) => set("pages", e.target.value)} placeholder="1-3" />
              <p className="text-[12px] text-muted-foreground">Only these pages are copied into a separate public sample, stamped as a sample. The paid PDF is never public.</p>
            </div>
          </fieldset>
        </Card>

        <Card aria-labelledby="pe-faq">
          <CardTitle
            hint="Six buyer questions (delivery, account, phone, a missing email, refunds, recurring) are on every page already. Add the ones about this product."
            action={
              <Button type="button" size="sm" variant="outline" disabled={locked || d.faqs.length >= 15} onClick={() => set("faqs", [...d.faqs, { q: "", a: "" }])}>
                <Plus className="h-4 w-4" aria-hidden /> Add question
              </Button>
            }
          >
            <span id="pe-faq">FAQs</span>
          </CardTitle>
          <fieldset disabled={locked} className="grid gap-3">
            {d.faqs.length === 0 && <p className="text-[13px] text-muted-foreground">No product questions yet.</p>}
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
        </Card>

        <Card aria-labelledby="pe-terms">
          <CardTitle hint="The store's purchase terms apply to every product. Add anything specific to this one.">
            <span id="pe-terms">Terms and search</span>
          </CardTitle>
          <fieldset disabled={locked} className="grid gap-4">
            <Field id="pe-t" label="Product terms (optional)" value={d.terms} max={3000} rows={4} onChange={(v) => set("terms", v)} />
            <Field id="pe-seo-t" label="Search title" value={d.seoTitle} max={70} onChange={(v) => set("seoTitle", v)} />
            <Field id="pe-seo-d" label="Search description" value={d.seoDescription} max={170} rows={2} onChange={(v) => set("seoDescription", v)} />
          </fieldset>
        </Card>
      </div>

      <div className="grid min-w-0 gap-5 lg:sticky lg:top-4">
        <Card aria-labelledby="pe-status">
          <CardTitle action={<ProductBadge status={p.status} />}>
            <span id="pe-status">On sale</span>
          </CardTitle>
          <div className="grid gap-3 text-[13.5px]">
            <p className="[overflow-wrap:anywhere] text-muted-foreground">{p.url}</p>
            <p>
              {money(p.promoPriceMinor ?? p.priceMinor, p.currency)} one-time
              {p.sales > 0 && <span className="text-muted-foreground"> · {p.sales} sold · {money(p.revenueMinor, p.currency)}</span>}
            </p>
            {p.notReady.length > 0 && (
              <div className="rounded-2xl bg-secondary/40 p-3">
                <p className="font-semibold">Before it can be published</p>
                <ul className="mt-1 list-disc pl-5 text-muted-foreground">{p.notReady.map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
            )}
            {p.dodoError && <p role="alert" className="text-destructive">Dodo Payments: {p.dodoError}</p>}
            {p.dodoSyncedAt && !p.dodoError && <p className="text-muted-foreground">Dodo product ready since {fmtDate(p.dodoSyncedAt, true)}.</p>}
            <div className="flex flex-wrap gap-2">
              {p.status !== "published" ? (
                <Button type="button" variant="lime" disabled={locked || !!busy || p.notReady.length > 0} onClick={() => void act("publish")}>
                  {busy === "publish" ? "Publishing..." : "Publish"}
                </Button>
              ) : (
                <Button type="button" variant="outline" disabled={!!busy} onClick={() => void act("unpublish")}>
                  {busy === "unpublish" ? "Unpublishing..." : "Unpublish"}
                </Button>
              )}
              <Button type="button" variant="outline" disabled={!!busy || locked} onClick={() => void preview()}>
                <Eye className="h-4 w-4" aria-hidden /> Preview
              </Button>
              <CopyButton variant="outline" text={p.url} label="Copy link" what="Link" />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="ghost">
                <Link href={`/admin/store/orders?product=${p.id}`}><ReceiptText className="h-4 w-4" aria-hidden /> View sales</Link>
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => void act("duplicate")}>
                <Copy className="h-4 w-4" aria-hidden /> Duplicate
              </Button>
              {p.status === "published" && (
                <Button type="button" size="sm" variant="ghost" disabled={!!busy} onClick={() => void act("sync")}>
                  <RefreshCw className="h-4 w-4" aria-hidden /> Check Dodo product
                </Button>
              )}
              {!locked && (
                <Button type="button" size="sm" variant="danger" disabled={!!busy} onClick={() => setArchiving(true)}>
                  <Archive className="h-4 w-4" aria-hidden /> Archive
                </Button>
              )}
            </div>
          </div>
        </Card>

        <Card aria-labelledby="pe-files">
          <CardTitle hint={`PDF up to ${fmtSize(FILE_MAX_BYTES)}. Buyers keep the version they bought.`}>
            <span id="pe-files">The PDF</span>
          </CardTitle>
          <div className="grid gap-3 text-[13.5px]">
            {p.file ? (
              <p>
                <FileText className="mr-1.5 inline h-4 w-4" aria-hidden />
                <span className="font-semibold [overflow-wrap:anywhere]">{p.file.fileName}</span>
                <span className="block text-muted-foreground">Version {p.file.version} · {p.file.pageCount} pages · {fmtSize(p.file.sizeBytes)}</span>
              </p>
            ) : (
              <p className="text-muted-foreground">No PDF yet.</p>
            )}
            <Picker accept="application/pdf,.pdf" disabled={locked || !!busy} label={busy === "file" ? "Checking the PDF..." : p.file ? "Upload a new version" : "Upload the PDF"} onPick={(f) => void upload("file", f)} />
            {p.versions.length > 1 && (
              <details className="text-[13px]">
                <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">All versions ({p.versions.length})</summary>
                <ul className="grid gap-1.5">
                  {p.versions.map((v) => (
                    <li key={v.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span>v{v.version} · {v.pageCount} pages · {fmtDate(v.createdAt)}{v.current ? " · current" : ""}</span>
                      <a href={`/api/admin/store/products/${p.id}/file?v=${v.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Open</a>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {p.file && p.versions.length <= 1 && (
              <a href={`/api/admin/store/products/${p.id}/file?v=${p.file.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">Open the stored PDF</a>
            )}
          </div>
        </Card>

        <Card aria-labelledby="pe-cover">
          <CardTitle hint={`PNG, JPG or WebP up to ${fmtSize(COVER_MAX_BYTES)}. A 3:4 portrait looks best.`}>
            <span id="pe-cover">Cover</span>
          </CardTitle>
          <div className="grid gap-3">
            {p.coverUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.coverUrl} alt={`Cover of ${p.title}`} className="aspect-[3/4] w-40 rounded-xl bg-secondary object-cover" />
            )}
            <Picker accept="image/png,image/jpeg,image/webp" disabled={locked || !!busy} label={busy === "cover" ? "Uploading..." : p.coverUrl ? "Replace the cover" : "Upload a cover"} onPick={(f) => void upload("cover", f)} />
          </div>
        </Card>

        <Card aria-labelledby="pe-samples">
          <CardTitle hint="What visitors can see before buying.">
            <span id="pe-samples">Samples</span>
          </CardTitle>
          <div className="grid gap-3 text-[13.5px]">
            {p.previews.length === 0 && <p className="text-muted-foreground">No samples yet.</p>}
            {p.previews.map((s) => (
              <div key={s.id} className="flex items-center gap-3 rounded-2xl bg-secondary/40 p-2.5">
                {s.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={s.url} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
                ) : (
                  <FileText className="h-6 w-6 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 [overflow-wrap:anywhere] hover:underline">{s.label || (s.kind === "pdf" ? "Sample PDF" : "Sample image")}</a>
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${s.label || "sample"}`} disabled={locked || !!busy} onClick={() => void removeSample(s.id)}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            ))}
            <Button type="button" size="sm" variant="outline" disabled={locked || !!busy || !p.file || !textToPages(d.pages).length} onClick={() => void rebuildSample()}>
              <RefreshCw className="h-4 w-4" aria-hidden /> {busy === "sample" ? "Building..." : "Build the sample PDF from the chosen pages"}
            </Button>
            <Picker accept="image/png,image/jpeg,image/webp" icon="image" disabled={locked || !!busy} label={busy === "previews" ? "Uploading..." : "Add a sample picture"} onPick={(f) => void upload("previews", f, f.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 80))} />
          </div>
        </Card>
      </div>

      {(dirty || error) && !locked && (
        <div className="sticky bottom-[var(--admin-bottom-float,2rem)] z-10 lg:col-span-2 lg:bottom-3">
          <Card tone="float" className="flex flex-wrap items-center justify-between gap-3 p-3 sm:p-3">
            <p role="status" className={error ? "text-[13.5px] text-destructive" : "text-[13.5px] text-muted-foreground"}>{error || "Unsaved changes."}</p>
            <div className="flex gap-2">
              {dirty && (
                <Button type="button" variant="ghost" disabled={!!busy} onClick={() => { setD(fromView(p)); setError(""); }}>
                  Discard
                </Button>
              )}
              <Button type="button" variant="lime" disabled={!!busy || !dirty} onClick={() => void save()}>
                {busy === "save" ? "Saving..." : "Save"}
              </Button>
            </div>
          </Card>
        </div>
      )}

      <AiSheet draft={ai} onClose={() => setAi(null)} onUse={(patch) => setD((x) => ({ ...x, ...patch }))} />
      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        title="Archive this product?"
        body="It comes off sale and can't be edited again. Buyers keep their downloads. You can duplicate it later."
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

type Patch = Partial<Draft>;

/** The AI draft beside the form: each part is used on its own or all at once, and nothing is saved until Save. */
function AiSheet({ draft, onClose, onUse }: { draft: ProductDraft | null; onClose: () => void; onUse: (p: Patch) => void }) {
  const toast = useToast();
  if (!draft) return null;
  const parts: { key: string; label: string; text: string; patch: Patch }[] = [
    { key: "headline", label: "Headline", text: draft.headline, patch: { headline: draft.headline } },
    { key: "subtitle", label: "Subtitle", text: draft.subtitle, patch: { subtitle: draft.subtitle } },
    { key: "summary", label: "Short description", text: draft.summary, patch: { summary: draft.summary } },
    { key: "description", label: "Long description", text: draft.description, patch: { description: draft.description } },
    { key: "benefits", label: "What you'll get", text: listToText(draft.benefits), patch: { benefits: listToText(draft.benefits) } },
    { key: "outcomes", label: "What you'll be able to do", text: listToText(draft.outcomes), patch: { outcomes: listToText(draft.outcomes) } },
    { key: "audience", label: "Who this is for", text: listToText(draft.audience), patch: { audience: listToText(draft.audience) } },
    { key: "problems", label: "Problems it helps with", text: listToText(draft.problems), patch: { problems: listToText(draft.problems) } },
    { key: "toc", label: "Table of contents", text: tocToText(draft.toc), patch: { toc: tocToText(draft.toc) } },
    { key: "faqs", label: "FAQs", text: draft.faqs.map((f) => `${f.q}\n${f.a}`).join("\n\n"), patch: { faqs: draft.faqs } },
    { key: "seoTitle", label: "Search title", text: draft.seoTitle, patch: { seoTitle: draft.seoTitle } },
    { key: "seoDescription", label: "Search description", text: draft.seoDescription, patch: { seoDescription: draft.seoDescription } },
  ].filter((x) => x.text.trim());
  const all = Object.assign({}, ...parts.map((x) => x.patch)) as Patch;
  const use = (patch: Patch, what: string) => {
    onUse(patch);
    toast(`${what} copied into the form. Check it, then Save.`, "ok");
  };
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title="AI draft from the PDF"
      description={`Written from the first ${draft.pagesRead} pages. Check every line against the PDF before you publish.`}
      footer={
        <Button type="button" variant="lime" onClick={() => { use(all, "The whole draft"); onClose(); }}>
          Use all (except the title)
        </Button>
      }
    >
      <div className="grid gap-4 text-[13.5px]">
        {draft.titles.length > 0 && (
          <section className="grid gap-2">
            <h3 className="font-semibold">Title ideas</h3>
            {draft.titles.map((t) => (
              <div key={t} className="flex items-center justify-between gap-2 rounded-2xl bg-secondary/40 p-2.5">
                <span className="min-w-0 [overflow-wrap:anywhere]">{t}</span>
                <Button type="button" size="sm" variant="outline" onClick={() => use({ title: t }, "The title")}>Use</Button>
              </div>
            ))}
          </section>
        )}
        {parts.map((x) => (
          <section key={x.key} className="grid gap-2 rounded-2xl bg-secondary/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold">{x.label}</h3>
              <Button type="button" size="sm" variant="outline" onClick={() => use(x.patch, x.label)}>Use</Button>
            </div>
            <p className="whitespace-pre-line text-muted-foreground [overflow-wrap:anywhere]">{x.text}</p>
          </section>
        ))}
        {draft.dropped.length > 0 && (
          <section className="grid gap-1.5">
            <h3 className="font-semibold">Left out</h3>
            <p className="text-muted-foreground">These lines made claims the store never makes (earnings, guarantees, reviews or bonuses), so they were removed:</p>
            <ul className="list-disc pl-5 text-muted-foreground">{draft.dropped.map((x, i) => <li key={i}>{x}</li>)}</ul>
          </section>
        )}
      </div>
    </Sheet>
  );
}
