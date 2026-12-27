import "server-only";
import { createHash } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream, StandardFonts, rgb } from "pdf-lib";
import { COVER_MAX_BYTES, FILE_MAX_BYTES, IMAGE_TYPES, PREVIEW_IMAGE_MAX_BYTES } from "./core";

/**
 * R1594 upload checks for the paid PDF, and the public sample built from it.
 * There is no antivirus engine on the server, so a PDF is judged on its structure: a real PDF header and end marker,
 * a document pdf-lib can fully parse, no password, at least one page, and no active content (scripts, launch
 * actions, embedded files, rich media, XFA forms, form submission). Anything active is refused outright rather
 * than stripped, because the paid file is kept byte-for-byte as uploaded (its sha256 is recorded per version).
 */
export type PdfCheck = { ok: true; pageCount: number; sha256: string; sizeBytes: number; title: string } | { ok: false; reason: string };

const ACTIVE = ["JavaScript", "JS", "Launch", "EmbeddedFile", "EmbeddedFiles", "RichMedia", "XFA", "SubmitForm", "ImportData", "GoToE", "GoToR"];

export function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Names of active-content keys found anywhere in the document (indirect objects, object streams included). */
export function activeContent(doc: PDFDocument): string[] {
  const found = new Set<string>();
  const look = (d: PDFDict) => {
    for (const k of ACTIVE) if (d.has(PDFName.of(k))) found.add(k);
    const s = d.get(PDFName.of("S"));
    if (s instanceof PDFName && ACTIVE.includes(s.decodeText())) found.add(s.decodeText());
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) look(obj);
    else if (obj instanceof PDFStream) look(obj.dict);
    else if (obj instanceof PDFArray) for (const v of obj.asArray()) if (v instanceof PDFDict) look(v);
  }
  look(doc.catalog);
  return [...found];
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfCheck> {
  if (!bytes.length) return { ok: false, reason: "The file is empty." };
  if (bytes.length > FILE_MAX_BYTES) return { ok: false, reason: `The PDF is over ${Math.round(FILE_MAX_BYTES / 1024 / 1024)} MB. Compress it and upload again.` };
  const head = Buffer.from(bytes.subarray(0, 1024)).toString("latin1");
  if (!head.includes("%PDF-")) return { ok: false, reason: "That isn't a PDF file." };
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString("latin1");
  if (!tail.includes("%%EOF")) return { ok: false, reason: "The PDF looks cut off (no end marker). Export it again and re-upload." };
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    const name = (e as Error)?.constructor?.name ?? "";
    if (/Encrypted/i.test(name) || /encrypt/i.test(String((e as Error)?.message))) return { ok: false, reason: "The PDF is password protected. Remove the protection and upload again." };
    return { ok: false, reason: "The PDF could not be read. It may be damaged; export it again and re-upload." };
  }
  const pageCount = doc.getPageCount();
  if (pageCount < 1) return { ok: false, reason: "The PDF has no pages." };
  const active = activeContent(doc);
  if (active.length) return { ok: false, reason: `The PDF contains active content (${active.join(", ")}). Export it again as a plain PDF without scripts, attachments or forms.` };
  return { ok: true, pageCount, sha256: sha256(bytes), sizeBytes: bytes.length, title: (doc.getTitle() ?? "").slice(0, 200) };
}

const ascii = (s: string) => s.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").slice(0, 90);

/**
 * A separate, public sample: only the chosen pages, copied into a new document with a small "Sample" footer.
 * The paid file is never published; this is what visitors may open.
 */
export async function buildPreview(paid: Uint8Array, pages: number[], o: { title: string; url: string }): Promise<{ bytes: Uint8Array; pages: number[] }> {
  const src = await PDFDocument.load(paid, { updateMetadata: false });
  const keep = [...new Set(pages)].filter((n) => Number.isInteger(n) && n >= 1 && n <= src.getPageCount()).sort((a, b) => a - b);
  if (!keep.length) throw new Error("Pick at least one page that exists in the PDF.");
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, keep.map((n) => n - 1));
  const font = await out.embedFont(StandardFonts.Helvetica);
  const note = ascii(`Free sample of "${o.title}". Get the full PDF at ${o.url}`);
  for (const p of copied) {
    out.addPage(p);
    const { width } = p.getSize();
    const size = Math.max(6, Math.min(9, width / 70));
    p.drawRectangle({ x: 0, y: 0, width, height: size * 2.6, color: rgb(1, 1, 1), opacity: 0.85 });
    p.drawText(note, { x: 12, y: size * 0.9, size, font, color: rgb(0.2, 0.2, 0.22), maxWidth: width - 24 });
  }
  out.setTitle(`${ascii(o.title)} (sample)`);
  out.setProducer("Outlly");
  out.setCreator("Outlly Store");
  return { bytes: await out.save({ useObjectStreams: true }), pages: keep };
}

/** First pages only, for the AI reader: keeps the request small whatever the size of the book. */
export async function firstPages(paid: Uint8Array, n: number): Promise<Uint8Array> {
  const src = await PDFDocument.load(paid, { updateMetadata: false });
  if (src.getPageCount() <= n) return paid;
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, Array.from({ length: n }, (_, i) => i));
  for (const p of copied) out.addPage(p);
  return out.save({ useObjectStreams: true });
}

export type ImageCheck = { ok: true; bytes: Uint8Array; contentType: "image/webp"; width: number; height: number } | { ok: false; reason: string };

/** Covers and preview pictures: real JPEG/PNG/WebP by magic bytes, then re-encoded (metadata and anything hidden dropped). */
export async function cleanImage(bytes: Uint8Array, declared: string, kind: "cover" | "preview"): Promise<ImageCheck> {
  const max = kind === "cover" ? COVER_MAX_BYTES : PREVIEW_IMAGE_MAX_BYTES;
  if (!bytes.length) return { ok: false, reason: "The image is empty." };
  if (bytes.length > max) return { ok: false, reason: `Images are up to ${Math.round(max / 1024 / 1024)} MB.` };
  if (!(IMAGE_TYPES as readonly string[]).includes(declared)) return { ok: false, reason: "Use a JPG, PNG or WebP image." };
  const b = Buffer.from(bytes.subarray(0, 12));
  const real = (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP");
  if (!real) return { ok: false, reason: "That file isn't a JPG, PNG or WebP image." };
  try {
    const sharp = (await import("sharp")).default;
    const edge = kind === "cover" ? 1600 : 1400;
    const { data, info } = await sharp(bytes, { limitInputPixels: 40_000_000 }).rotate().resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer({ resolveWithObject: true });
    return { ok: true, bytes: new Uint8Array(data), contentType: "image/webp", width: info.width, height: info.height };
  } catch {
    return { ok: false, reason: "The image could not be read. Try another file." };
  }
}
