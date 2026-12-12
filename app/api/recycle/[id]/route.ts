import { json, route } from "@/lib/http";
import { changeRule, listRules } from "@/lib/recycle/rules";

export const dynamic = "force-dynamic";

/** R1447: pause, resume or stop a repeat, or change its gap and count. Answers with the whole list. */
export const PATCH = route(async (req, { user, params }) => {
  await changeRule(user, params.id, await req.json());
  return json({ rules: await listRules(user) });
});

/** Stop is final: the rule stays in the list as Stopped, and copies already booked stay booked. */
export const DELETE = route(async (_req, { user, params }) => {
  await changeRule(user, params.id, { status: "stopped" });
  return json({ rules: await listRules(user) });
});
