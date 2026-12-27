import { NextResponse } from "next/server";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { db } from "@/lib/db";
import { FILE_MAX_BYTES } from "@/lib/store/core";
import { uploadFile } from "@/lib/store/products";
import { PRIVATE_BUCKET, storeFiles } from "@/lib/store/storage";
import { readUpload } from "@/lib/store/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** R1594 a new version of the paid PDF. Checked (type, structure, scripts, size) before it is stored; past buyers keep theirs. */
export const POST = adminRoute<{ params: { id: string } }>("store", async (req, { params, admin }) => {
  const f = await readUpload(req, FILE_MAX_BYTES, "PDF");
  return json({ product: await uploadFile(params.id.slice(0, 40), f.bytes, f.name, admin) });
}, [12, 60_000]);

/** An admin opens a stored version to check it: a two-minute signed link, never a public one. */
export const GET = adminRoute<{ params: { id: string } }>("store", async (req, { params }) => {
  const versionId = (req.nextUrl.searchParams.get("v") ?? "").slice(0, 40);
  const v = await db.digitalProductVersion.findFirst({ where: { id: versionId, productId: params.id.slice(0, 40) } });
  if (!v) throw new HttpError(404, "That file version doesn't exist.", "NOT_FOUND");
  const url = await storeFiles().signedUrl(PRIVATE_BUCKET, v.fileKey, 120, v.fileName);
  return NextResponse.redirect(url, { status: 302, headers: { "cache-control": "private, no-store", "referrer-policy": "no-referrer" } });
}, [30, 60_000]);
