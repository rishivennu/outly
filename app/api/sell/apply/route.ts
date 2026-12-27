import { HttpError, json, route } from "@/lib/http";
import { SellerApplyInput, applyAsSeller } from "@/lib/marketplace/sellers";
import { SupportEmail, setSellerSupportEmail, studioSeller } from "@/lib/marketplace/views";

export const dynamic = "force-dynamic";

/** R1597 apply to sell (again after a failed Razorpay call): the full PAN and bank details go to Razorpay and only their last four are kept. */
export const POST = route(async (req, { user }) => {
  const s = await studioSeller(user);
  if (!s.gate.onboarding) throw new HttpError(503, "Seller sign-up isn't open yet.", "ONBOARDING_OFF");
  const { supportEmail, ...body } = (await req.json()) as Record<string, unknown>;
  const contact = SupportEmail.optional().parse(supportEmail ?? undefined);
  const input = SellerApplyInput.parse(body);
  const seller = await applyAsSeller(user.id, input);
  if (contact !== undefined) await setSellerSupportEmail(seller.id, contact);
  return json({ seller });
}, { limit: [5, 60_000] });
