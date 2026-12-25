import type {
  BridgeStatusChangedMessage,
  GetBridgeStatusResponse,
  GetDiagnosticsResponse,
} from "../src/background.js";
import type { BridgeStatus } from "../src/bridge-client.js";
import {
  CONFIG_DIR_NAME,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_TOKEN_FILE_NAME,
  generateToken,
  isBridgePort,
  isSaveServiceId,
  SAVE_SERVICE_IDS,
  SAVE_SERVICES,
  type DigestRouteFailure,
  type SaveServiceId,
  type SaveServiceResult,
} from "../src/bridge-protocol.js";
import {
  agentSnippets,
  bridgeStatusLine,
  gulletLaunchCommand,
  type StatusLine,
} from "../src/bridge-setup.js";
import { renderDiagnostics, type DiagnosticsGrants } from "../src/diagnostics.js";
import { DEFAULT_DUP_NOTICE_THRESHOLD, isDupNoticeThreshold } from "../src/dup-notice.js";
import {
  BRIDGE_ACCESS_REFUSED,
  BRIDGE_ORIGINS,
  CLIP_ORIGINS,
  DOWNLOADS_REFUSED,
  DOWNLOADS_REVOKED,
  downloadsGrant,
  originsGrant,
  requestDownloads,
  requestOrigins,
  SITES_REFUSED_FOR_NOTICE,
  SITES_REVOKED_FOR_NOTICE,
  ZOTERO_ACCESS_REFUSED,
  ZOTERO_ACCESS_REVOKED,
  ZOTERO_ORIGINS,
} from "../src/permissions.js";
import {
  newRuleId,
  TAB_GROUP_COLORS,
  type RuleDisposition,
  type SiteRule,
  type TabGroupColor,
} from "../src/site-rules.js";
import {
  loadSettings,
  saveSettings,
  type BridgePortMode,
  type ClipDestination,
  type ClipMode,
  type ScopeMode,
} from "../src/storage.js";
import { IS_CHROME, TARGET } from "../src/target.js";
import { vaultWarningFor } from "../src/vault-warning.js";
import {
  connectZotero,
  ZOTERO_ALLOWED_ONCE,
  ZoteroError,
  zoteroFailureMessage,
  zoteroReachability,
} from "../src/zotero.js";

/** What a reading list radio's value starts with when it names an app Gullet saves to. */
const SERVICE_VALUE = "service:";

const FALLBACK_SCOPE: ScopeMode = IS_CHROME ? "current-window" : "hidden-false";

// Framed means the browser's own extension-settings panel is hosting us, and it
// draws its own frame, heading and padding. CSP forbids an inline script, so
// this lands one module-execution late — on a page this small, before paint.
if (window.top !== window.self) document.documentElement.classList.add("embedded");

const stripFragment = document.getElementById("stripFragment") as HTMLInputElement;
const extraStripParams = document.getElementById("extraStripParams") as HTMLInputElement;
const obsidianVault = document.getElementById("obsidianVault") as HTMLInputElement;
const clippingsBaseFolder = document.getElementById("clippingsBaseFolder") as HTMLInputElement;
const groupingSkipList = document.getElementById("groupingSkipList") as HTMLInputElement;
const zoteroRoutingEnabled = document.getElementById("zoteroRoutingEnabled") as HTMLInputElement;
const zoteroStatusEl = document.getElementById("zoteroStatus") as HTMLParagraphElement;
const zoteroConnect = document.getElementById("zoteroConnect") as HTMLButtonElement;
const zoteroCollection = document.getElementById("zoteroCollection") as HTMLInputElement;
const zoteroWarning = document.getElementById("zoteroWarning") as HTMLParagraphElement;
const vaultWarning = document.getElementById("vaultWarning") as HTMLParagraphElement;
const downloadsWarning = document.getElementById("downloadsWarning") as HTMLParagraphElement;
const scopeRadios = document.querySelectorAll<HTMLInputElement>('input[name="scope"]');
const dupNoticeEnabled = document.getElementById("dupNoticeEnabled") as HTMLInputElement;
const suggestOldPosts = document.getElementById("suggestOldPosts") as HTMLInputElement;
const suggestSittings = document.getElementById("suggestSittings") as HTMLInputElement;
const dupNoticeThreshold = document.getElementById("dupNoticeThreshold") as HTMLInputElement;
const dupNoticeThresholdRow = document.getElementById("dupNoticeThresholdRow") as HTMLDivElement;
const dupNoticeWarning = document.getElementById("dupNoticeWarning") as HTMLParagraphElement;
const clipModeRadios = document.querySelectorAll<HTMLInputElement>('input[name="clipMode"]');
const clipDestinationRadios = document.querySelectorAll<HTMLInputElement>(
  'input[name="clipDestination"]',
);
const saveServiceCard = document.getElementById("saveServiceCard") as HTMLTemplateElement;
for (const id of SAVE_SERVICE_IDS) {
  const card = saveServiceCard.content.cloneNode(true) as DocumentFragment;
  (card.querySelector("input") as HTMLInputElement).value = `${SERVICE_VALUE}${id}`;
  (card.querySelector("strong") as HTMLElement).textContent = SAVE_SERVICES[id].name;
  saveServiceCard.before(card);
}
const saveServiceBlock = document.getElementById("saveServiceBlock") as HTMLDivElement;
const saveServiceStatus = document.getElementById("saveServiceStatus") as HTMLParagraphElement;
const saveServiceKey = document.getElementById("saveServiceKey") as HTMLInputElement;
const saveServiceConnect = document.getElementById("saveServiceConnect") as HTMLButtonElement;
const saveServiceForget = document.getElementById("saveServiceForget") as HTMLButtonElement;
const saveServiceHint = document.getElementById("saveServiceHint") as HTMLElement;
const saveServiceKeyLink = document.getElementById("saveServiceKeyLink") as HTMLAnchorElement;
const readingListRadios = document.querySelectorAll<HTMLInputElement>('input[name="readingList"]');
const readingApp = document.getElementById("readingApp") as HTMLInputElement;
const readingWarning = document.getElementById("readingWarning") as HTMLParagraphElement;
const notesFolder = document.getElementById("notesFolder") as HTMLSpanElement;
const obsidianVaultBlock = document.getElementById("obsidianVaultBlock") as HTMLDivElement;
const clipModeBlock = document.getElementById("clipModeBlock") as HTMLDivElement;
const optionsInTabRadios = document.querySelectorAll<HTMLInputElement>(
  'input[name="optionsInTab"]',
);
const statusEl = document.getElementById("status") as HTMLParagraphElement;
const bridgeEnabled = document.getElementById("bridgeEnabled") as HTMLInputElement;
const bridgeAllowTabLoad = document.getElementById("bridgeAllowTabLoad") as HTMLInputElement;
const bridgePortModeRadios = document.querySelectorAll<HTMLInputElement>(
  'input[name="bridgePortMode"]',
);
const bridgeFixedPort = document.getElementById("bridgeFixedPort") as HTMLDivElement;
const bridgePort = document.getElementById("bridgePort") as HTMLInputElement;
const bridgeToken = document.getElementById("bridgeToken") as HTMLInputElement;
const bridgeTokenCopy = document.getElementById("bridgeTokenCopy") as HTMLButtonElement;
const bridgeTokenReveal = document.getElementById("bridgeTokenReveal") as HTMLButtonElement;
const bridgeTokenGenerate = document.getElementById("bridgeTokenGenerate") as HTMLButtonElement;
const bridgeStatusEl = document.getElementById("bridgeStatus") as HTMLParagraphElement;
const bridgeDetails = document.getElementById("bridgeDetails") as HTMLDivElement;
const bridgeWarning = document.getElementById("bridgeWarning") as HTMLParagraphElement;
const agentSnippetsEl = document.getElementById("agentSnippets") as HTMLDivElement;
const bridgeSnippet = document.getElementById("bridgeSnippet") as HTMLPreElement;
const bridgeSnippetCopy = document.getElementById("bridgeSnippetCopy") as HTMLButtonElement;
const bridgeLaunchCommand = document.getElementById("bridgeLaunchCommand") as HTMLElement;
const diagnosticsCopy = document.getElementById("diagnosticsCopy") as HTMLButtonElement;

function parseParams(text: string): string[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * `save()` persists the whole settings object from DOM state, so it must never
 * run before `load()` has populated it — an empty `bridgeToken` field would be
 * written over a real token, revoking the bridge as a side effect of touching
 * an unrelated switch. Flipping the toggle is enough to trigger it, because the
 * change listener saves directly.
 */
let loaded = false;

async function load(): Promise<void> {
  const settings = await loadSettings();
  stripFragment.checked = settings.stripFragment;
  extraStripParams.value = (settings.extraStripParams ?? []).join(", ");
  obsidianVault.value = settings.obsidianVault;
  clippingsBaseFolder.value = settings.clippingsBaseFolder;
  readingApp.value = settings.readingApp;
  const reading = settings.readingService
    ? `${SERVICE_VALUE}${settings.readingService}`
    : settings.readingApp
      ? "app"
      : "note";
  for (const radio of readingListRadios) radio.checked = radio.value === reading;
  // A stored choice was connected when it was made, so it is not undone by a
  // Gullet that is not running now.
  serviceChosen = settings.readingService;
  updateReadingList();
  if (settings.readingService) void askSaveService();
  groupingSkipList.value = settings.groupingSkipList.join(", ");
  zoteroRoutingEnabled.checked = settings.zoteroRoutingEnabled;
  zoteroCollection.value = settings.zoteroCollection;
  zoteroKeyHeld = settings.zoteroApiKey.length > 0;
  // Routing writes through the loopback grant, which Chrome lets the user take
  // back. Same shape as the notice and the file destination: revert, say why,
  // persist, so the switch is off and clickable — the whole recovery path. Only
  // for a grant seen to be missing.
  if (settings.zoteroRoutingEnabled && (await originsGrant(ZOTERO_ORIGINS)) === "missing") {
    zoteroRoutingEnabled.checked = false;
    setZoteroWarning(ZOTERO_ACCESS_REVOKED);
    await saveSettings({ zoteroRoutingEnabled: false });
  }
  renderZoteroStatus();
  rules = settings.siteRules;
  renderRules();
  updateVaultWarning();
  for (const radio of scopeRadios) {
    radio.checked = radio.value === settings.scope;
  }
  dupNoticeEnabled.checked = settings.dupNoticeEnabled;
  dupNoticeThreshold.value = String(settings.dupNoticeThreshold);
  suggestOldPosts.checked = settings.suggestOldPosts;
  suggestSittings.checked = settings.suggestSittings;
  // The notice is injected into web pages, so it is only real while the site
  // grant behind it is — and on Chrome that grant is optional and revocable.
  // Same shape as the file destination below: revert, say why, persist, so the
  // switch is off and clickable, which is the whole recovery path. Only for a
  // grant seen to be missing; a check that threw is not evidence.
  if (settings.dupNoticeEnabled && (await originsGrant(CLIP_ORIGINS)) === "missing") {
    dupNoticeEnabled.checked = false;
    setDupNoticeWarning(SITES_REVOKED_FOR_NOTICE);
    await saveSettings({ dupNoticeEnabled: false });
  }
  updateDupNotice();
  for (const radio of clipModeRadios) {
    radio.checked = radio.value === settings.clipMode;
  }
  for (const radio of clipDestinationRadios) {
    radio.checked = radio.value === settings.clipDestination;
  }
  // A stored file destination is only real while the grant behind it is, and
  // that grant can be taken back from the browser's own extension settings.
  // Rendering it as a working choice would leave every clip failing with the
  // page saying nothing — and re-selecting the already-checked radio fires no
  // `change`, so this page would have no way to ask for it back either. Revert,
  // say why, and persist: the radio is then unchecked and clickable, which is
  // the whole recovery path. Same answer onboarding's `init` gives.
  //
  // Only for a grant seen to be missing. This branch *writes*, so a
  // `permissions.contains` that merely threw would rewrite the destination the
  // user chose on the strength of a question we failed to ask.
  if (settings.clipDestination === "file" && (await downloadsGrant()) === "missing") {
    selectObsidian();
    setDownloadsWarning(DOWNLOADS_REVOKED);
    // Not `save()`: that persists the whole form and refuses to run before
    // `loaded`, which is still false here.
    await saveSettings({ clipDestination: "obsidian" });
  }
  updateClipDestination();
  for (const radio of optionsInTabRadios) {
    radio.checked = (radio.value === "tab") === settings.optionsInTab;
  }
  bridgeEnabled.checked = settings.bridgeEnabled;
  updateBridgeDetails();
  bridgeAllowTabLoad.checked = settings.bridgeAllowTabLoad;
  for (const radio of bridgePortModeRadios) {
    radio.checked = radio.value === settings.bridgePortMode;
  }
  bridgePort.value = String(settings.bridgePort);
  bridgeToken.value = settings.bridgeToken;
  // Repaints the snippet itself, so no separate updateBridgeSnippet() here.
  updateBridgePortMode();
  if (IS_CHROME) {
    // Chrome has no tab.hidden / workspaces, so the scope choice is fixed.
    const scopeBlock = scopeRadios[0]?.closest(".setting.block") as HTMLElement | null;
    if (scopeBlock) scopeBlock.hidden = true;
    // Chrome's embedded options are a modal on chrome://extensions, too narrow
    // for this page, so the Chrome build stays on `open_in_tab: true` and there
    // is no choice to offer. The whole section goes, not just the radios.
    const layoutSection = document.getElementById("optionsLayout")?.closest("section");
    if (layoutSection) (layoutSection as HTMLElement).hidden = true;
  }
  loaded = true;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function flashStatus(msg: string): void {
  statusEl.textContent = msg;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    statusEl.textContent = "";
  }, 1200);
}

async function save(): Promise<void> {
  if (!loaded) return;
  const checked = [...scopeRadios].find((r) => r.checked);
  const scope: ScopeMode = (checked?.value as ScopeMode) ?? FALLBACK_SCOPE;
  const checkedClipMode = [...clipModeRadios].find((r) => r.checked);
  const clipMode: ClipMode = (checkedClipMode?.value as ClipMode) ?? "clipboard";
  const bridgePortMode = selectedBridgePortMode();
  const clipDestination = selectedClipDestination();
  await browser.storage.local.set({
    stripFragment: stripFragment.checked,
    extraStripParams: parseParams(extraStripParams.value),
    scope,
    dupNoticeEnabled: dupNoticeEnabled.checked,
    dupNoticeThreshold: parseThreshold(dupNoticeThreshold.value),
    clipDestination,
    obsidianVault: obsidianVault.value.trim(),
    clippingsBaseFolder: clippingsBaseFolder.value.trim(),
    // An app with no name, or not connected, is not a choice yet, so the last one stands.
    ...(readsToApp()
      ? readingApp.value.trim()
        ? { readingApp: readingApp.value.trim(), readingService: "" }
        : {}
      : readsToService() === ""
        ? { readingApp: "", readingService: "" }
        : readsToService() === serviceChosen
          ? { readingApp: "", readingService: serviceChosen }
          : {}),
    groupingSkipList: parseParams(groupingSkipList.value),
    clipMode,
    zoteroRoutingEnabled: zoteroRoutingEnabled.checked,
    zoteroCollection: zoteroCollection.value.trim(),
    // `zoteroApiKey` is deliberately absent: only Connect writes it, so no
    // switch or keystroke on this page can disconnect Zotero as a side effect.
    optionsInTab: [...optionsInTabRadios].find((r) => r.checked)?.value !== "embedded",
    bridgeEnabled: bridgeEnabled.checked,
    bridgeAllowTabLoad: bridgeAllowTabLoad.checked,
    bridgePortMode,
    bridgePort: parsePort(bridgePort.value),
    // Still only written when we have one, now that the field is editable. An
    // empty box is ambiguous — mid-paste, or selected-and-deleted on the way to
    // typing — and persisting it would revoke the sidecar's access for what is
    // usually a keystroke rather than a decision. Turning the bridge off is the
    // toggle above; replacing the token is Generate or a paste. Neither needs
    // "empty" to mean anything.
    ...(bridgeToken.value.trim() ? { bridgeToken: bridgeToken.value.trim() } : {}),
  });
  flashStatus("Saved");
}

function parsePort(raw: string): number {
  // Fall back rather than persist a value the sidecar could never listen on.
  const value = raw.trim();
  const port = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  return isBridgePort(port) ? port : DEFAULT_BRIDGE_PORT;
}

/** Fall back rather than persist a threshold no count could ever reach. */
function parseThreshold(raw: string): number {
  const value = raw.trim();
  const threshold = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  return isDupNoticeThreshold(threshold) ? threshold : DEFAULT_DUP_NOTICE_THRESHOLD;
}

/** The threshold only means something while the notice is on. */
function updateDupNotice(): void {
  dupNoticeThresholdRow.hidden = !dupNoticeEnabled.checked;
}

/** Like `setDownloadsWarning`: never `hidden`, so it is a live region when the text lands. */
function setDupNoticeWarning(message: string): void {
  dupNoticeWarning.textContent = message;
}

function selectedClipDestination(): ClipDestination {
  const selected = [...clipDestinationRadios].find((radio) => radio.checked)?.value;
  return selected === "file" ? "file" : "obsidian";
}

/**
 * The vault name and the clipboard-versus-URI handoff are questions only
 * Obsidian asks. Leaving them on screen in file mode reads as "still required",
 * which is the one thing this destination exists to stop being true.
 */
function updateClipDestination(): void {
  const file = selectedClipDestination() === "file";
  obsidianVaultBlock.hidden = file;
  notesFolder.textContent = file ? "~/Tabglutton" : "your vault";
  clipModeBlock.hidden = file;
}

function selectedReadingList(): string {
  return [...readingListRadios].find((radio) => radio.checked)?.value ?? "note";
}

function readsToApp(): boolean {
  return selectedReadingList() === "app";
}

/** The app Gullet is to save to, by the radio alone: it may not be connected yet. */
function readsToService(): SaveServiceId | "" {
  const id = selectedReadingList().slice(SERVICE_VALUE.length);
  return selectedReadingList().startsWith(SERVICE_VALUE) && isSaveServiceId(id) ? id : "";
}

/** The app `save()` may store: the stored one, or one Gullet has said is connected. */
let serviceChosen: SaveServiceId | "" = "";
/** The newest question to Gullet, so an older answer never paints over it. */
let serviceAsk = 0;

const SERVICE_PROBLEM: Partial<Record<DigestRouteFailure, string>> = {
  "key-rejected": "It did not accept that token.",
  "app-busy": "It is limiting requests. Try again in a minute.",
  "app-unreachable": "Gullet could not reach it.",
  "app-refused": "It gave an answer Gullet does not understand.",
  "write-error": "Gullet could not store the token.",
  "bridge-off": "Turn on the bridge first.",
  offline: "Gullet is not running. Start an agent session, then try again.",
  outdated: "Update Gullet first.",
  "no-answer": "Gullet did not answer.",
};

/**
 * Ask Gullet about the selected app: whether its stored key works (no `key`),
 * to keep this one, or to forget it (`null`). A choice is stored once connected,
 * and stays stored after that until the user picks something else.
 */
async function askSaveService(key?: string | null): Promise<void> {
  const service = readsToService();
  if (!service) return;
  const ask = ++serviceAsk;
  const paint = (tone: string, text: string, connected: boolean): void => {
    saveServiceStatus.dataset.tone = tone;
    saveServiceStatus.textContent = text;
    saveServiceKey.hidden = saveServiceConnect.hidden = saveServiceHint.hidden = connected;
    saveServiceForget.hidden = !connected;
    saveServiceConnect.disabled = saveServiceForget.disabled = false;
  };
  saveServiceConnect.disabled = saveServiceForget.disabled = true;
  saveServiceStatus.dataset.tone = "off";
  saveServiceStatus.textContent = key === undefined ? "Checking…" : "Asking Gullet…";
  const { name } = SAVE_SERVICES[service];
  let result: SaveServiceResult | undefined;
  try {
    result = (await browser.runtime.sendMessage({
      type: "save-service",
      service,
      ...(key === undefined ? {} : { key }),
    })) as SaveServiceResult | undefined;
  } catch {
    // The background page is gone; the same as no answer.
  }
  if (ask !== serviceAsk || readsToService() !== service) return;
  if (result?.connected) {
    saveServiceKey.value = "";
    paint("live", `Connected to ${name}.`, true);
    if (serviceChosen === service) return;
    serviceChosen = service;
    await save();
    return;
  }
  const reason = result?.reason ?? "no-answer";
  if (reason === "not-connected") {
    const chosen = serviceChosen === service;
    paint(
      "off",
      chosen
        ? "Not connected. Pages stay open until you connect it."
        : "Connect it to save this choice.",
      false,
    );
    return;
  }
  paint("fault", SERVICE_PROBLEM[reason] ?? "Gullet did not answer.", false);
}

/** The app's name, or its key, is only asked for when that app is chosen. */
function updateReadingList(): void {
  const service = readsToService();
  saveServiceBlock.hidden = !service;
  if (service) {
    const { name, keyUrl } = SAVE_SERVICES[service];
    saveServiceKey.placeholder = `${name} access token`;
    saveServiceKey.setAttribute("aria-label", `${name} access token`);
    saveServiceKeyLink.href = keyUrl;
  }
  readingApp.hidden = !readsToApp();
  readingWarning.textContent =
    readsToApp() && !readingApp.value.trim() ? "Name the app to save this choice." : "";
}

function selectedBridgePortMode(): BridgePortMode {
  const selected = [...bridgePortModeRadios].find((radio) => radio.checked)?.value;
  return selected === "fixed" ? "fixed" : "auto";
}

function updateBridgePortMode(): void {
  const fixed = selectedBridgePortMode() === "fixed";
  bridgeFixedPort.hidden = !fixed;
  bridgePort.disabled = !fixed;
  updateBridgeSnippet();
}

/** Text inputs save on a trailing edge, so a save is not issued per keystroke. */
function queueSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void save(), 400);
}

for (const el of [
  stripFragment,
  bridgeAllowTabLoad,
  ...scopeRadios,
  ...clipModeRadios,
  ...optionsInTabRadios,
]) {
  el.addEventListener("change", () => void save());
}

function selectObsidian(): void {
  for (const radio of clipDestinationRadios) radio.checked = radio.value === "obsidian";
}

/**
 * The region is never `hidden`. A `role="status"` element that is hidden until
 * it has text is not in the accessibility tree when the text arrives, so a
 * screen-reader user would have their destination reverted with nothing spoken.
 * Empty, it collapses to no height — see the `:empty` rule in options.css.
 */
function setDownloadsWarning(message: string): void {
  downloadsWarning.textContent = message;
}

/**
 * A pending grant request does not block the page — Gecko's doorhanger is
 * non-modal — so a second choice can land while the first is still waiting.
 * Only the newest request gets to speak for the page; an older one resolving
 * late would otherwise write its verdict over a selection it no longer
 * describes. The persisted value is written by the newest handler either way.
 */
let destinationGeneration = 0;

// `downloads` is optional, and selecting the file destination is the one moment
// a user gesture exists to ask for it — the background page, where the writing
// happens, never has one. A refusal leaves the destination on Obsidian rather
// than persisting a choice whose every clip could only fail, and says so rather
// than moving the radio back under the user with no explanation. Reverting is
// also what keeps the remedy available: the file radio goes back to unchecked,
// so clicking it fires `change` and asks again.
for (const radio of clipDestinationRadios) {
  radio.addEventListener("change", () => {
    void (async () => {
      const generation = ++destinationGeneration;
      // First await in the handler; see requestDownloads on why nothing precedes it.
      const refused = selectedClipDestination() === "file" && !(await requestDownloads());
      if (generation !== destinationGeneration) return;
      if (refused) selectObsidian();
      setDownloadsWarning(refused ? DOWNLOADS_REFUSED : "");
      updateClipDestination();
      await save();
    })();
  });
}

// The notice is injected into whatever page the user is on, which on Chrome
// needs the same site grant Devour asks for at its click — and this switch is
// the one click the notice ever gets, since the background page that shows it
// has no gesture. A refusal leaves the switch off rather than persisting a
// notice that could only ever fail to appear.
dupNoticeEnabled.addEventListener("change", () => {
  void (async () => {
    // First await in the handler; see requestOrigins on why nothing may precede it.
    if (dupNoticeEnabled.checked && !(await requestOrigins(CLIP_ORIGINS))) {
      dupNoticeEnabled.checked = false;
      setDupNoticeWarning(SITES_REFUSED_FOR_NOTICE);
      updateDupNotice();
      return;
    }
    setDupNoticeWarning("");
    updateDupNotice();
    await save();
  })();
});
// Saved alone, never by `save()`: the popup's × writes these too, and a page left
// open would write its old answer back with the next unrelated change.
suggestOldPosts.addEventListener("change", () => {
  void saveSettings({ suggestOldPosts: suggestOldPosts.checked });
});
suggestSittings.addEventListener("change", () => {
  void saveSettings({ suggestSittings: suggestSittings.checked });
});
dupNoticeThreshold.addEventListener("input", queueSave);
// Snap what was typed to what was saved, so the field never shows a value the
// notice is not actually using.
dupNoticeThreshold.addEventListener("change", () => {
  dupNoticeThreshold.value = String(parseThreshold(dupNoticeThreshold.value));
});

// `bridgeEnabled` is not in that list because switching it on is the one moment
// we can ask for site access to the sidecar's loopback origin: Chrome requires a
// user gesture, and the background page — where the dialling happens — never has
// one. A refusal leaves the toggle off rather than persisting an enabled bridge
// that could only ever report "needs access".
bridgeEnabled.addEventListener("change", () => {
  void (async () => {
    // First await in the handler; see requestOrigins on why nothing may precede it.
    if (bridgeEnabled.checked && !(await requestOrigins(BRIDGE_ORIGINS))) {
      bridgeEnabled.checked = false;
      bridgeWarning.textContent = BRIDGE_ACCESS_REFUSED;
      updateBridgeDetails();
      return;
    }
    bridgeWarning.textContent = "";
    // A bridge switched on with no token dials nothing, and step 1 is then a
    // button to press before anything else can happen. Make the token here
    // instead: synchronous, after the grant, so the request above is still the
    // handler's first await.
    if (bridgeEnabled.checked && !bridgeToken.value.trim()) {
      bridgeToken.value = generateToken();
      updateBridgeSnippet();
    }
    updateBridgeDetails();
    await save();
    await refreshBridgeStatus();
  })();
});

/** The setup steps only mean something while the bridge is on. */
function updateBridgeDetails(): void {
  bridgeDetails.hidden = !bridgeEnabled.checked;
}
extraStripParams.addEventListener("input", queueSave);
obsidianVault.addEventListener("input", () => {
  updateVaultWarning();
  queueSave();
});
clippingsBaseFolder.addEventListener("input", queueSave);
readingApp.addEventListener("input", () => {
  updateReadingList();
  queueSave();
});
for (const radio of readingListRadios) {
  radio.addEventListener("change", () => {
    if (readsToService() !== serviceChosen) serviceChosen = "";
    updateReadingList();
    if (readsToApp()) readingApp.focus();
    if (readsToService()) void askSaveService();
    else void save();
  });
}
function connectSaveService(): void {
  const key = saveServiceKey.value.trim();
  if (key) void askSaveService(key);
  else saveServiceKey.focus();
}
saveServiceConnect.addEventListener("click", connectSaveService);
saveServiceKey.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing && !saveServiceConnect.disabled) connectSaveService();
});
saveServiceForget.addEventListener("click", () => void askSaveService(null));
groupingSkipList.addEventListener("input", queueSave);
zoteroCollection.addEventListener("input", queueSave);

// ---------- Zotero ----------

/** Whether a key is stored. The key itself never reaches this page's DOM. */
let zoteroKeyHeld = false;

/** Like `setDupNoticeWarning`: never `hidden`, so it is a live region when the text lands. */
function setZoteroWarning(message: string): void {
  zoteroWarning.textContent = message;
}

function renderZoteroStatus(waiting = false): void {
  zoteroStatusEl.dataset.tone = waiting ? "wait" : zoteroKeyHeld ? "live" : "off";
  zoteroStatusEl.textContent = waiting
    ? "Waiting for you to answer in Zotero…"
    : zoteroKeyHeld
      ? "Connected."
      : "Not connected.";
  zoteroConnect.textContent = zoteroKeyHeld ? "Connect again" : "Connect to Zotero";
}

/**
 * Say so now if Zotero is not there to take a paper, rather than at the first
 * Devour. A local GET with no key, so asking costs nothing; never overwrites a
 * message already showing, which is about something the user just did.
 */
async function checkZoteroReachable(): Promise<void> {
  const reach = await zoteroReachability();
  if (reach !== "ready" && !zoteroWarning.textContent) {
    setZoteroWarning(zoteroFailureMessage(reach));
  }
}

// Routing writes to Zotero over loopback, which on Chrome needs a host grant
// only a click can ask for — the background page that saves never has one. A
// refusal leaves the switch off rather than persisting routing whose every
// paper could only fail.
zoteroRoutingEnabled.addEventListener("change", () => {
  void (async () => {
    // First await in the handler; see requestOrigins on why nothing may precede it.
    if (zoteroRoutingEnabled.checked && !(await requestOrigins(ZOTERO_ORIGINS))) {
      zoteroRoutingEnabled.checked = false;
      setZoteroWarning(ZOTERO_ACCESS_REFUSED);
      renderZoteroStatus();
      return;
    }
    setZoteroWarning("");
    renderZoteroStatus();
    await save();
    if (zoteroRoutingEnabled.checked) await checkZoteroReachable();
  })();
});

// Zotero shows its own dialog and holds the request open until it is answered,
// so this can wait as long as the user does. Only an Always Allow is kept: a
// one-time key is spent by the first of the several writes a paper takes.
zoteroConnect.addEventListener("click", () => {
  void (async () => {
    // First await in the handler, for the same reason as the switch: the grant
    // may have been revoked since routing was switched on.
    if (!(await requestOrigins(ZOTERO_ORIGINS))) {
      setZoteroWarning(ZOTERO_ACCESS_REFUSED);
      return;
    }
    zoteroConnect.disabled = true;
    setZoteroWarning("");
    renderZoteroStatus(true);
    try {
      const result = await connectZotero();
      if (result.kind === "connected") {
        await saveSettings({ zoteroApiKey: result.key });
        zoteroKeyHeld = true;
      } else {
        setZoteroWarning(ZOTERO_ALLOWED_ONCE);
      }
    } catch (err) {
      setZoteroWarning(
        err instanceof ZoteroError ? err.message : zoteroFailureMessage("unreachable"),
      );
    } finally {
      zoteroConnect.disabled = false;
      renderZoteroStatus();
    }
  })();
});

// ---------- site rules ----------

const rulesList = document.getElementById("rulesList") as HTMLUListElement;
const ruleAdd = document.getElementById("ruleAdd") as HTMLButtonElement;

/**
 * The live model the cards below edit in place. Saved as its own key, never
 * through `save()` — that function persists the rest of the form, and rules
 * are structured data with their own timing (text edits debounce, structural
 * edits persist at once).
 */
let rules: SiteRule[] = [];

const DISPOSITION_OPTIONS: ReadonlyArray<[RuleDisposition, string]> = [
  ["devour", "Devour normally"],
  ["never-devour", "Never devour"],
  ["auto-close", "Close without saving"],
  ["zotero", "Send to Zotero"],
];

let rulesSaveTimer: ReturnType<typeof setTimeout> | undefined;

function saveRules(): void {
  if (rulesSaveTimer) clearTimeout(rulesSaveTimer);
  rulesSaveTimer = undefined;
  // Trimmed on the way out, not while typing — a subfolder mid-word carries a
  // trailing space the user has not finished with yet. A group whose name
  // trims away is no group.
  void saveSettings({
    siteRules: rules.map((rule) => {
      const clone: SiteRule = {
        ...rule,
        hostMatches: [...rule.hostMatches],
        subfolder: rule.subfolder.trim(),
      };
      const groupName = rule.group?.name.trim();
      if (rule.group && groupName) {
        clone.group = { name: groupName, color: rule.group.color };
      } else {
        delete clone.group;
      }
      return clone;
    }),
  }).then(() => flashStatus("Saved"));
}

function queueRulesSave(): void {
  if (rulesSaveTimer) clearTimeout(rulesSaveTimer);
  rulesSaveTimer = setTimeout(saveRules, 400);
}

const RULE_ICON_NS = "http://www.w3.org/2000/svg";

/** House glyph style: 16-unit viewBox, 1.4px stroke, round caps. */
function ruleIcon(d: string): SVGSVGElement {
  const svg = document.createElementNS(RULE_ICON_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(RULE_ICON_NS, "path");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

function ruleActionButton(
  label: string,
  d: string,
  disabled: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "icon rule-icon";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.disabled = disabled;
  btn.append(ruleIcon(d));
  btn.addEventListener("click", onClick);
  return btn;
}

function renderRuleCard(rule: SiteRule, index: number): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "rule-card";

  const topRow = document.createElement("div");
  topRow.className = "rule-row";

  const hosts = document.createElement("input");
  hosts.type = "text";
  hosts.className = "field mono rule-hosts";
  hosts.placeholder = "github.com, gist.github.com or reddit.com/r/rust";
  hosts.value = rule.hostMatches.join(", ");
  hosts.setAttribute("aria-label", "Sites this rule matches");
  hosts.addEventListener("input", () => {
    rule.hostMatches = parseParams(hosts.value);
    queueRulesSave();
  });

  const actions = document.createElement("div");
  actions.className = "rule-actions";
  actions.append(
    ruleActionButton("Move rule up", "M8 12V4M4.5 7.5 8 4l3.5 3.5", index === 0, () => {
      [rules[index - 1], rules[index]] = [rules[index]!, rules[index - 1]!];
      saveRules();
      renderRules();
    }),
    ruleActionButton(
      "Move rule down",
      "M8 4v8M4.5 8.5 8 12l3.5-3.5",
      index === rules.length - 1,
      () => {
        [rules[index], rules[index + 1]] = [rules[index + 1]!, rules[index]!];
        saveRules();
        renderRules();
      },
    ),
    ruleActionButton("Remove rule", "M4 4l8 8M12 4l-8 8", false, () => {
      rules.splice(index, 1);
      saveRules();
      renderRules();
    }),
  );
  actions.lastElementChild?.classList.add("danger");

  topRow.append(hosts, actions);

  const bottomRow = document.createElement("div");
  bottomRow.className = "rule-row";

  const disposition = document.createElement("select");
  disposition.className = "field rule-disposition";
  disposition.setAttribute("aria-label", "What Devour does with matching tabs");
  for (const [value, label] of DISPOSITION_OPTIONS) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    option.selected = value === rule.disposition;
    disposition.append(option);
  }

  const subfolder = document.createElement("input");
  subfolder.type = "text";
  subfolder.className = "field rule-subfolder";
  subfolder.placeholder = "Subfolder (optional)";
  subfolder.value = rule.subfolder;
  subfolder.setAttribute("aria-label", "Subfolder under the clippings folder");
  subfolder.hidden = rule.disposition !== "devour";
  subfolder.addEventListener("input", () => {
    rule.subfolder = subfolder.value;
    queueRulesSave();
  });

  disposition.addEventListener("change", () => {
    const value = disposition.value as RuleDisposition;
    rule.disposition = value;
    // Toggled in place rather than re-rendered, so the select keeps focus. The
    // subfolder only means something to a rule that files a note.
    subfolder.hidden = value !== "devour";
    saveRules();
  });

  bottomRow.append(disposition, subfolder);

  // Grouping is orthogonal to the disposition: a never-devour rule can still
  // want its keepers gathered in the tab strip. Name empty = no group.
  const groupRow = document.createElement("div");
  groupRow.className = "rule-row";

  const groupName = document.createElement("input");
  groupName.type = "text";
  groupName.className = "field rule-group-name";
  groupName.placeholder = "Tab group (optional)";
  groupName.value = rule.group?.name ?? "";
  groupName.setAttribute("aria-label", "Tab-strip group name for matching tabs");

  const swatch = document.createElement("span");
  const groupColor = document.createElement("select");
  groupColor.className = "field rule-group-color";
  groupColor.setAttribute("aria-label", "Tab group colour");
  for (const color of TAB_GROUP_COLORS) {
    const option = document.createElement("option");
    option.value = color;
    option.textContent = color;
    option.selected = color === (rule.group?.color ?? "grey");
    groupColor.append(option);
  }
  groupColor.disabled = !rule.group;

  const paintSwatch = (): void => {
    swatch.className = `group-swatch swatch-${groupColor.value}`;
    swatch.classList.toggle("swatch-off", !rule.group);
  };
  paintSwatch();

  groupName.addEventListener("input", () => {
    if (groupName.value.trim()) {
      rule.group = { name: groupName.value, color: groupColor.value as TabGroupColor };
    } else {
      delete rule.group;
    }
    groupColor.disabled = !rule.group;
    paintSwatch();
    queueRulesSave();
  });

  groupColor.addEventListener("change", () => {
    if (rule.group) rule.group.color = groupColor.value as TabGroupColor;
    paintSwatch();
    saveRules();
  });

  groupRow.append(groupName, swatch, groupColor);
  li.append(topRow, bottomRow, groupRow);
  return li;
}

function renderRules(): void {
  if (rules.length === 0) {
    const empty = document.createElement("li");
    empty.className = "rules-empty";
    empty.textContent = "No rules. Devour files everything into the clippings folder.";
    rulesList.replaceChildren(empty);
    return;
  }
  rulesList.replaceChildren(...rules.map(renderRuleCard));
}

ruleAdd.addEventListener("click", () => {
  rules.push({ id: newRuleId(), hostMatches: [], subfolder: "", disposition: "devour" });
  saveRules();
  renderRules();
  rulesList.querySelector<HTMLInputElement>(".rule-card:last-child .rule-hosts")?.focus();
});

// ---------- agent bridge ----------

for (const radio of bridgePortModeRadios) {
  radio.addEventListener("change", () => {
    updateBridgePortMode();
    void save().then(refreshBridgeStatus);
  });
}

bridgePort.addEventListener("input", () => {
  updateBridgeSnippet();
  queueSave();
});

bridgeTokenGenerate.addEventListener("click", () => {
  bridgeToken.value = generateToken();
  updateBridgeSnippet();
  void save();
});

// Typing updates the snippet but does not persist. Every write of `bridgeToken`
// is a revocation — the handshake pins the token it proved, so a live socket
// drops — and saving per keystroke would tear the bridge down once per character
// while someone pastes or types one in. `change` fires on blur or Enter, which is
// when the value is actually meant.
bridgeToken.addEventListener("input", updateBridgeSnippet);
bridgeToken.addEventListener("change", () => {
  // Trimmed because the common way to get a token here is a paste, and a copied
  // secret routinely arrives with a trailing newline or a stray space. That would
  // otherwise be a token that looks identical to the one in the sidecar's config
  // and silently fails every handshake.
  const trimmed = bridgeToken.value.trim();
  if (trimmed !== bridgeToken.value) bridgeToken.value = trimmed;
  updateBridgeSnippet();
  void save();
});

// The token stays masked unless asked for. Copy works either way, so revealing
// it is only ever needed to eyeball one against a config file.
//
// The eye governs the config snippet below as well, not just this field. Masking
// the field while rendering the same secret in full a few hundred pixels lower
// protected nothing: this page gets screenshotted into bug reports and pasted
// into agent sessions, and the snippet is the part people capture.
bridgeTokenReveal.addEventListener("click", () => {
  setTokenRevealed(bridgeToken.type === "password");
});

function tokenRevealed(): boolean {
  return bridgeToken.type === "text";
}

function setTokenRevealed(reveal: boolean): void {
  bridgeToken.type = reveal ? "text" : "password";
  bridgeTokenReveal.setAttribute("aria-pressed", String(reveal));
  const label = reveal ? "Hide token" : "Reveal token";
  bridgeTokenReveal.setAttribute("aria-label", label);
  bridgeTokenReveal.title = label;
  bridgeTokenReveal.classList.toggle("revealed", reveal);
  updateBridgeSnippet();
}

bridgeTokenCopy.addEventListener("click", () => {
  if (!bridgeToken.value) {
    flashStatus("No token yet");
    return;
  }
  void copyText(bridgeToken.value, "Token copied");
});

bridgeSnippetCopy.addEventListener("click", () => {
  const command = bridgeSnippetText(false);
  if (command === null) {
    flashStatus("No token yet");
    return;
  }
  void copyText(command, "Setup command copied");
});

async function copyText(text: string, okMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    flashStatus(okMessage);
  } catch (err) {
    console.warn("[tabglutton] clipboard write failed", err);
    flashStatus("Copy failed");
  }
}

/**
 * Null when there is no token yet — one notion of "nothing to install", shared
 * by the rendered snippet and the copy button. Rendering a runnable command
 * around a placeholder invited someone to select the `<pre>` by hand and write
 * that placeholder into the token file, which the button's guard never covered.
 *
 * @param masked render the token as dots rather than the secret itself. The
 * displayed snippet is masked unless the eye is open; "Copy setup command"
 * always passes `false`, so the clipboard gets a command that actually works.
 */
function bridgeSnippetText(masked: boolean): string | null {
  if (!bridgeToken.value) return null;
  const token = masked ? "•".repeat(24) : bridgeToken.value;
  const tokenPath = `"$config_dir/${DEFAULT_TOKEN_FILE_NAME}"`;
  return (
    `config_dir="\${XDG_CONFIG_HOME:-$HOME/.config}/${CONFIG_DIR_NAME}"\n` +
    'mkdir -p "$config_dir" && chmod 700 "$config_dir" &&\n' +
    `(umask 077; printf '%s\\n' ${shellQuote(token)} > ${tokenPath}) &&\n` +
    `chmod 600 ${tokenPath}`
  );
}

/** Single-quote arbitrary pasted tokens without giving the shell code to run. */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function updateBridgeSnippet(): void {
  const code = bridgeSnippet.querySelector("code");
  if (code) {
    code.textContent =
      bridgeSnippetText(!tokenRevealed()) ?? "Generate or paste a token in step 1 first.";
  }
  const mode = selectedBridgePortMode();
  const port = parsePort(bridgePort.value);
  bridgeLaunchCommand.textContent = gulletLaunchCommand(mode, port);
  renderAgentSnippets(mode, port);
}

/** One block per agent, each with its own Copy. None of them carries the token. */
function renderAgentSnippets(mode: "auto" | "fixed", port: number): void {
  agentSnippetsEl.replaceChildren(
    ...agentSnippets(mode, port).map((snippet) => {
      const block = document.createElement("div");
      block.className = "agent-snippet";
      const head = document.createElement("div");
      head.className = "agent-snippet-head";
      const name = document.createElement("strong");
      name.textContent = snippet.agent;
      const where = document.createElement("small");
      where.textContent = snippet.where;
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "quiet";
      copy.textContent = "Copy";
      copy.setAttribute("aria-label", `Copy the ${snippet.agent} setup`);
      copy.addEventListener("click", () => {
        void copyText(snippet.text, `${snippet.agent} setup copied`);
      });
      head.append(name, where, copy);
      const pre = document.createElement("pre");
      pre.className = "snippet";
      const code = document.createElement("code");
      code.textContent = snippet.text;
      pre.append(code);
      block.append(head, pre);
      return block;
    }),
  );
}

/** Pieces written with `textContent`, code pieces as `<code>`. */
function renderStatusLine(el: HTMLElement, line: StatusLine): void {
  el.dataset.tone = line.tone;
  el.replaceChildren(
    ...line.pieces.map((piece) => {
      if (typeof piece === "string") return document.createTextNode(piece);
      const code = document.createElement("code");
      code.textContent = piece.code;
      return code;
    }),
  );
}

function renderBridgeStatus(status: BridgeStatus, port?: number): void {
  renderStatusLine(
    bridgeStatusEl,
    bridgeStatusLine(status, {
      ...(port === undefined ? {} : { port }),
      enabled: bridgeEnabled.checked,
      portMode: selectedBridgePortMode(),
      fixedPort: parsePort(bridgePort.value),
      version: browser.runtime.getManifest().version,
    }),
  );
}

async function refreshBridgeStatus(): Promise<void> {
  let status: BridgeStatus = "disabled";
  let port: number | undefined;
  try {
    const res = (await browser.runtime.sendMessage({ type: "get-bridge-status" })) as
      | GetBridgeStatusResponse
      | undefined;
    if (res) {
      status = res.status;
      port = res.port;
    }
  } catch {
    // Background asleep or restarting; infer from the settings we rendered
    // rather than showing an error the user cannot act on. This mirrors
    // BridgeClient.isConfigured() — enabled *and* holding a token — because
    // guessing from the toggle alone reports "waiting" for a bridge that has
    // no token and is therefore not dialling at all.
    status = bridgeEnabled.checked && bridgeToken.value ? "idle" : "disabled";
  }
  renderBridgeStatus(status, port);
}

// The background pushes every transition, so this page never polls — on Chrome
// MV3 a poll would keep the service worker awake for as long as it is open.
browser.runtime.onMessage.addListener((raw: unknown) => {
  const msg = raw as Partial<BridgeStatusChangedMessage> | null;
  if (msg?.type === "bridge-status-changed" && msg.status) {
    renderBridgeStatus(msg.status, msg.port);
  }
});
// Resync on return to the tab, in case a push landed while it was hidden.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void refreshBridgeStatus();
});

function updateVaultWarning(): void {
  const msg = vaultWarningFor(obsidianVault.value);
  vaultWarning.textContent = msg;
  vaultWarning.hidden = !msg;
}

// ---------- troubleshooting ----------

/**
 * The three grants, read from this page rather than from the background.
 *
 * That split is the whole reason the block is assembled here. Every
 * `permissions.contains` resets Chrome's 30s MV3 idle timer, and asking from
 * the service worker — which the diagnostics message has just woken — would
 * hold it resident for another half minute each time someone clicks. An
 * extension page's call never touches that clock, and this page has the click.
 */
async function diagnosticsGrants(): Promise<DiagnosticsGrants> {
  const [sites, loopback, downloads] = await Promise.all([
    originsGrant(CLIP_ORIGINS),
    originsGrant(BRIDGE_ORIGINS),
    downloadsGrant(),
  ]);
  return { sites, loopback, downloads };
}

/**
 * A background page that will not answer is itself one of the likelier causes
 * of the report being filed, so the block says so and carries the half it could
 * gather rather than refusing to produce anything.
 */
async function diagnosticsText(): Promise<string> {
  const grants = await diagnosticsGrants();
  let facts: GetDiagnosticsResponse | undefined;
  try {
    facts = (await browser.runtime.sendMessage({ type: "get-diagnostics" })) as
      | GetDiagnosticsResponse
      | undefined;
  } catch (err) {
    console.warn("[tabglutton] diagnostics request failed", err);
  }
  return renderDiagnostics(
    {
      version: browser.runtime.getManifest().version,
      target: TARGET,
      grants,
      background: facts,
    },
    Date.now(),
  );
}

diagnosticsCopy.addEventListener("click", () => {
  void (async () => {
    // `clipboardWrite` is a declared permission, so the awaits above the write
    // cannot cost it a gesture it never needed. They can still cost it the
    // document's *focus* — click here, switch window, and Chrome refuses the
    // write — which is why `copyText` reports a failure rather than assuming one
    // cannot happen.
    await copyText(await diagnosticsText(), "Diagnostics copied");
  })();
});

const rerunButton = document.getElementById("rerunOnboarding") as HTMLButtonElement | null;
rerunButton?.addEventListener("click", async () => {
  await browser.storage.local.set({ onboardingComplete: false });
  await browser.tabs.create({ url: browser.runtime.getURL("onboarding/onboarding.html") });
});

const logoMark = document.getElementById("logo-mark");
if (logoMark) {
  void (async () => {
    try {
      const res = await fetch(browser.runtime.getURL("icons/logo-mark.svg"));
      if (!res.ok) return;
      const text = await res.text();
      const doc = new DOMParser().parseFromString(text, "image/svg+xml");
      const svg = doc.documentElement;
      if (svg && svg.nodeName.toLowerCase() === "svg") {
        logoMark.replaceChildren(document.importNode(svg, true));
      }
    } catch (err) {
      console.warn("[tabglutton] logo load failed", err);
    }
  })();
}

// Sequenced, not fired in parallel: refreshBridgeStatus() falls back to reading
// the rendered settings when the background is asleep, which is the normal case
// on MV3 when this page opens. Racing it against load() meant that fallback read
// an unpopulated checkbox and reported "Off" for a bridge that was connected.
void (async () => {
  await load();
  await refreshBridgeStatus();
  if (zoteroRoutingEnabled.checked) await checkZoteroReachable();
})();
