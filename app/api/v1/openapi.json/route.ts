import { NextResponse } from "next/server";
import { CANONICAL_ORIGIN } from "@/lib/hosts";
import { openApiDocument } from "@/lib/openapi";
import { CREDENTIAL_PLATFORMS } from "@/lib/domain";
import { credentialPlatformOn, loadKeys } from "@/lib/social/keys";

export const dynamic = "force-dynamic";

/**
 * R1433: the OpenAPI 3.1 description of /api/v1. Public and the same for everyone, so no key. R1436: platforms switched
 * off for everyone are left out (a super admin's own studio may still use them, but the document is for the public),
 * and the cache is short so a switch change shows within minutes.
 */
export async function GET() {
  await loadKeys();
  const off = CREDENTIAL_PLATFORMS.filter((p) => !credentialPlatformOn(p));
  return NextResponse.json(openApiDocument(CANONICAL_ORIGIN, off), {
    headers: { "cache-control": "public, max-age=300, s-maxage=300", "access-control-allow-origin": "*" },
  });
}
