/**
 * Runtime host-permission grants.
 *
 * Chrome's build declares no `host_permissions` at all — `build.ts` moves them
 * to `optional_host_permissions` — so the install prompt says nothing about
 * reading websites and the two features that genuinely need site access ask for
 * it when they are first used. Firefox keeps them in `host_permissions`, where
 * MV3 already treats them as optional-at-install and grants them through the
 * post-install doorhanger; `request()` there resolves `true` without prompting,
 * which is why none of the call sites branch on the target.
 *
 * Dedup — the default flow — needs neither grant. Closing a tab and reading its
 * title and URL come from the `tabs` permission, so someone who only ever
 * devours duplicates is never asked for anything.
 */

/**
 * Every site, because the Defuddle extractor is injected into whichever tabs are
 * being clipped and a tab list is not knowable in advance.
 */
export const CLIP_ORIGINS = ["*://*/*"];

/**
 * The bridge sidecar. Match patterns carry no port, so this one covers every
 * `bridgePort` the user could pick.
 */
export const BRIDGE_ORIGINS = ["http://127.0.0.1/*"];

/**
 * Zotero's local API at 127.0.0.1:23119. Zotero sends no CORS headers, so a
 * host grant is the only way an extension reaches it. The same pattern as
 * `BRIDGE_ORIGINS` (match patterns carry no port), which is why the manifest
 * needs no new entry: Chrome already lists it as optional and Firefox's
 * all-sites host permission covers it. Asked for when the user switches routing
 * on.
 */
export const ZOTERO_ORIGINS = ["http://127.0.0.1/*"];

/**
 * A grant, with "could not ask" kept apart from "not granted" — see
 * `downloadsGrant` for why every caller that *acts* needs the third answer.
 */
export type PermissionGrant = "held" | "missing" | "unknown";

/**
 * Safe to call anywhere, including the background page. Answers only what has
 * already been granted — it never prompts, so it cannot substitute for
 * `requestOrigins` in a flow that needs the access.
 */
export async function originsGrant(origins: string[]): Promise<PermissionGrant> {
  try {
    return (await browser.permissions.contains({ origins })) ? "held" : "missing";
  } catch (err) {
    console.warn("[tabglutton] origin permission check failed", err);
    return "unknown";
  }
}

/**
 * The fail-safe collapse, for the callers that gate on the access itself. A
 * check that threw reads as "not held": everything downstream of this either
 * refuses to inject or declines to dial, and neither costs anything it cannot
 * retry.
 */
export async function hasOrigins(origins: string[]): Promise<boolean> {
  return (await originsGrant(origins)) === "held";
}

/**
 * The `downloads` grant, with "could not ask" kept apart from "not granted".
 *
 * The file destination writes through `downloads`, which is optional on both
 * engines rather than required — Firefox renders it as "Download files and read
 * and modify the browser's download history", and a *newly* required permission
 * disables an existing Chrome install until the user re-approves it. Neither
 * cost is worth charging every user for a destination most will never pick.
 *
 * Three answers rather than two, because every caller here *acts* on a missing
 * grant — reverting the destination the user chose, persisting that revert,
 * refusing a whole run, telling an agent the permission is gone — and doing any
 * of that over a `permissions.contains` that merely threw would turn a failed
 * read into destroyed state and a false claim. `unknown` therefore means "carry
 * on as before" everywhere: the same rule the clip verifier states, that
 * inability to check is never a verdict. Never prompts; safe from the
 * background page, for the same reason as `hasOrigins`.
 */
export async function downloadsGrant(): Promise<PermissionGrant> {
  try {
    return (await browser.permissions.contains({ permissions: ["downloads"] }))
      ? "held"
      : "missing";
  } catch (err) {
    console.warn("[tabglutton] downloads permission check failed", err);
    return "unknown";
  }
}

/** The fail-safe collapse, for the one caller that wants a refusal either way. */
async function hasDownloads(): Promise<boolean> {
  return (await downloadsGrant()) === "held";
}

/**
 * What a surface that *has* a gesture says when the file destination has no
 * grant behind it. Shared by onboarding and the options page because both do
 * the same thing about it: revert the destination to Obsidian. Reverting is
 * what makes the remedy performable at all — re-selecting an already-checked
 * radio fires no `change`, so a file radio left checked can never ask again.
 */
export const DOWNLOADS_REFUSED =
  "Download access was declined, so files would have nowhere to go — the destination is back on Obsidian. Choose Markdown files again to ask once more.";
export const DOWNLOADS_REVOKED =
  "Tabglutton no longer has permission to save downloads, so the destination is back on Obsidian. Choose Markdown files to grant it again.";

/**
 * What the options page says when the duplicate notice cannot have the site
 * access it is drawn with. The notice is injected into the page the user is on,
 * so it needs the same grant Devour does, and the switch is the one click it
 * gets. Firefox carries the grant in `host_permissions` and only loses it from
 * about:addons; Chrome asks at the switch, so switching on again re-asks there.
 */
export const SITES_REFUSED_FOR_NOTICE =
  "Site access was declined, so the notice has no page to appear on — it stays off. Switch it on again to ask once more, or grant access to all sites from the browser's own extension settings.";
export const SITES_REVOKED_FOR_NOTICE =
  "Tabglutton no longer has access to sites, so the duplicate notice has no page to appear on and is off. Switch it on again to grant access.";

/**
 * What the options page says when Zotero routing cannot have the loopback grant
 * it writes through. Same recovery shape as the notice: the switch goes back
 * off, so switching it on again is a click that asks — and so is Connect, which
 * a `zotero` site rule needs even with the switch off.
 */
export const ZOTERO_ACCESS_REFUSED =
  "Access to Zotero on this computer was declined, so Tabglutton cannot reach it. Switching routing on or pressing Connect to Zotero asks again.";
export const ZOTERO_ACCESS_REVOKED =
  "Tabglutton no longer has access to Zotero on this computer, so routing papers there is off. Switch it on again to grant it.";
/** Said under the bridge switch when its loopback grant is refused. */
export const BRIDGE_ACCESS_REFUSED =
  "Tabglutton needs your permission to reach Gullet on this computer. Turn the bridge on again and allow it.";
/** The fact and the remedy, for Devour and the bridge, which cannot ask. */
export const ZOTERO_ACCESS_GONE =
  "Tabglutton has no access to Zotero on this computer. Press Connect to Zotero in Tabglutton's settings, which asks for it.";

/**
 * What a routed clip or `zotero_attach_pdf` says when a paper's source could
 * not be fetched and the site grant turns out to be gone: on Chrome the grant is optional and
 * revocable, and without it the fetch fails exactly the way a site that is down
 * does.
 */
export const SITE_ACCESS_GONE_FOR_PAPER =
  "Tabglutton has no access to sites, so it could not read this paper's citation data. Devour asks for that access when it starts; allow it there, then try again.";

/**
 * What the surfaces with no gesture say instead. Neither the background page
 * nor the bridge can ask for anything, so both name the one place that can —
 * and that name is only truthful because the options page reverts the
 * destination when it finds the grant gone, leaving the radio clickable.
 */
export const DOWNLOADS_REMEDY =
  "The destination in Tabglutton's settings reverts to Obsidian while the permission is missing, so choosing Markdown files there again is what asks the browser for it.";

/** The fact and the remedy in one sentence, for every surface that just reports. */
export const DOWNLOADS_GONE = `Tabglutton no longer has permission to save downloads. ${DOWNLOADS_REMEDY}`;

/**
 * Prompt if needed, and report whether the access is now held.
 *
 * **Must be the first `await` inside a click handler**, for the transient
 * activation reason spelled out on `requestOrigins`.
 */
export async function requestDownloads(): Promise<boolean> {
  let granted = false;
  try {
    granted = await browser.permissions.request({ permissions: ["downloads"] });
  } catch (err) {
    console.warn("[tabglutton] downloads permission request failed", err);
  }
  return granted || (await hasDownloads());
}

/**
 * Prompt if needed, and report whether the access is now held.
 *
 * **Must be the first `await` inside a click handler.** Chrome gates
 * `permissions.request` on transient user activation, and awaiting any other
 * extension API first drops the activation off the callstack — the request then
 * rejects with "may only be called from a user gesture" even though a real
 * click is what got us here. That is also why there is no `hasOrigins` check in
 * front of it: `request()` already resolves `true` without showing anything when
 * the permission is held, so the pre-check would buy nothing and cost the
 * gesture.
 */
export async function requestOrigins(origins: string[]): Promise<boolean> {
  let granted = false;
  try {
    granted = await browser.permissions.request({ origins });
  } catch (err) {
    console.warn("[tabglutton] permission request failed", err);
  }
  if (granted) return true;
  // A refusal and "that request was not legal here" are the same `false` from
  // the caller's side, and they want opposite outcomes. Firefox declares these
  // origins in `host_permissions` rather than `optional_host_permissions` — the
  // engines disagree about whether those may be re-requested at runtime — so ask
  // what we actually hold before reporting a denial. On Chrome a real refusal
  // still answers false here, because nothing was granted.
  return await hasOrigins(origins);
}
