import { NextResponse, type NextRequest } from "next/server";
import { assertSameOrigin, json } from "@/lib/http";
import { destroyAdminSession, getAdmin } from "@/lib/admin/auth";
import { db } from "@/lib/db";

/** Works from a plain <form method="post"> (303 back to sign in) and from fetch. */
export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
  } catch {
    return json({ error: "Blocked." }, { status: 403 });
  }
  // R1623: an explicit sign-out also stops alerts on this browser (AdminPushBridge names its device in the form), so the
  // next person at a shared computer never sees them. A session that simply runs out keeps its alerts.
  const device = (await req.formData().catch(() => null))?.get("device");
  if (typeof device === "string" && device && device.length <= 40) {
    const admin = await getAdmin().catch(() => null);
    if (admin) await db.adminPushSub.deleteMany({ where: { id: device, adminId: admin.id } }).catch(() => null);
  }
  await destroyAdminSession();
  return NextResponse.redirect(new URL("/admin/login", req.url), 303);
}
