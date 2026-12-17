import "server-only";
import { getConfig } from "./settings";
import { getCurrentUser } from "./auth";
import { parseUiPrefs } from "./nav-config";
import { UI_STATE_CLASSIC, glassIntroEligible, normalizeGlass, resolveUi, type UiState } from "./ui-style";

/**
 * R1501: classic or Liquid Glass for this request. The person's saved pick (User.uiPrefs, every device), only while
 * the admin offers the glass. Never throws: classic on error. getCurrentUser is cached per request, so the studio
 * layout pays no extra read; the setting is the shared 15 s config cache.
 */
export async function uiFor(): Promise<UiState> {
  try {
    const [raw, user] = await Promise.all([getConfig("glass"), getCurrentUser()]);
    const cfg = normalizeGlass(raw);
    const prefs = parseUiPrefs(user?.uiPrefs);
    return { style: resolveUi(cfg, prefs.ui), offer: cfg.offer, intro: !!user && glassIntroEligible({ cfg, prefs }) };
  } catch {
    return { ...UI_STATE_CLASSIC };
  }
}
