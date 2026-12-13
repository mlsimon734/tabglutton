// `browser` is global: native on Firefox; on Chrome the bundle entry loads the
// webextension-polyfill global first (see writePolyfillGlobal in build.ts). A
// bare "webextension-polyfill" import here would not set the global anyway.
import { prettifyShortcut } from "../popup/lib.js";
import {
  landingStep,
  shortcutsFrom,
  stepMark,
  visibleSteps,
  type Destination,
  type Shortcuts,
  type StepKey,
} from "../src/onboarding-steps.js";
import {
  DOWNLOADS_REFUSED,
  DOWNLOADS_REVOKED,
  downloadsGrant,
  requestDownloads,
} from "../src/permissions.js";
import { BUILT_IN_RULES } from "../src/site-rules.js";
import { loadSettings, saveSettings } from "../src/storage.js";
import { closeOwnPage } from "../src/tab-close.js";
import { IS_CHROME } from "../src/target.js";
import { vaultWarningFor } from "../src/vault-warning.js";

const stepperItems = document.querySelectorAll<HTMLLIElement>("[data-step-indicator]");
const panels = document.querySelectorAll<HTMLElement>(".panel");
const backBtn = document.getElementById("backBtn") as HTMLButtonElement;
const nextBtn = document.getElementById("nextBtn") as HTMLButtonElement;
const doneBtn = document.getElementById("doneBtn") as HTMLButtonElement;
const destinationRadios = document.querySelectorAll<HTMLInputElement>(
  'input[name="clipDestination"]',
);
const downloadsWarning = document.getElementById("downloadsWarning") as HTMLParagraphElement;
const vaultBlock = document.getElementById("vaultBlock") as HTMLElement;
const vaultInput = document.getElementById("obsidianVault") as HTMLInputElement;
const vaultWarning = document.getElementById("vaultWarning") as HTMLParagraphElement;
const approveLink = document.getElementById("approveLink") as HTMLAnchorElement;
const foldersWhere = document.getElementById("foldersWhere") as HTMLElement;
const foldersExamples = document.getElementById("foldersExamples") as HTMLElement;
const popupKey = document.getElementById("popupKey") as HTMLElement;
const fullViewKey = document.getElementById("fullViewKey") as HTMLElement;
const shortcutNote = document.getElementById("shortcutNote") as HTMLParagraphElement;
const bridgeLink = document.getElementById("bridgeLink") as HTMLAnchorElement;

let currentStep: StepKey = "welcome";
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function selectedDestination(): Destination {
  return [...destinationRadios].find((radio) => radio.checked)?.value === "file"
    ? "file"
    : "obsidian";
}

function showStep(requested: StepKey): void {
  const steps = visibleSteps(selectedDestination());
  const step = landingStep(requested, steps);
  currentStep = step;
  const index = steps.indexOf(step);
  for (const panel of panels) {
    const active = panel.dataset.step === step;
    panel.hidden = !active;
    if (active) panel.setAttribute("data-active", "");
    else panel.removeAttribute("data-active");
  }
  for (const item of stepperItems) {
    const mark = stepMark(item.dataset.stepIndicator as StepKey, step, steps);
    item.hidden = mark === null;
    item.dataset.mark = mark ?? "";
    if (mark === "current") item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  }
  backBtn.hidden = index === 0;
  nextBtn.hidden = index === steps.length - 1;
  doneBtn.hidden = index !== steps.length - 1;
  updateNextEnabled();
  if (step === "obsidian") refreshApproveLink();
}

function updateNextEnabled(): void {
  // The vault name is the one field that can block the walkthrough, and only
  // when the notes are actually going to a vault.
  const needsVault = currentStep === "destination" && selectedDestination() === "obsidian";
  nextBtn.disabled = needsVault && vaultInput.value.trim().length === 0;
}

/** Everything on the page that the destination decides. */
function applyDestination(): void {
  const filing = selectedDestination();
  vaultBlock.hidden = filing === "file";
  foldersWhere.textContent = filing === "file" ? "in your download folder" : "in your vault";
  // The choice rewrites the sequence itself — which steps exist, whether Next is
  // blocked — so re-run the step rather than patching the pieces.
  showStep(currentStep);
}

function selectObsidian(): void {
  for (const radio of destinationRadios) radio.checked = radio.value === "obsidian";
}

/**
 * The region is never `hidden`. A `role="status"` element that is hidden until
 * it has text is not in the accessibility tree when the text arrives, so a
 * screen-reader user would have their destination reverted with nothing spoken.
 * Empty, it collapses to no height — see the `:empty` rule in onboarding.css.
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

// `downloads` is optional, and the destination click is the one moment in
// onboarding a user gesture exists to ask for it — the background page, where
// the writing happens, never has one. A refusal reverts to Obsidian rather than
// persisting a choice whose every clip could only fail, and says how to ask
// again. Reverting is also what makes that remedy possible: the file radio goes
// back to unchecked, so clicking it fires `change` again. Re-selecting a radio
// that is already checked fires nothing at all.
for (const radio of destinationRadios) {
  radio.addEventListener("change", () => {
    void (async () => {
      const generation = ++destinationGeneration;
      // First await in the handler; see requestDownloads on why nothing precedes it.
      const refused = selectedDestination() === "file" && !(await requestDownloads());
      if (generation !== destinationGeneration) return;
      if (refused) selectObsidian();
      setDownloadsWarning(refused ? DOWNLOADS_REFUSED : "");
      applyDestination();
      // Also written on Done; persisted here so a walkthrough abandoned midway
      // does not silently keep the destination the user just moved off.
      await saveSettings({ clipDestination: selectedDestination() });
    })();
  });
}

function updateVaultWarning(): void {
  const msg = vaultWarningFor(vaultInput.value);
  vaultWarning.textContent = msg;
  vaultWarning.hidden = !msg;
}

function refreshApproveLink(): void {
  const vault = vaultInput.value.trim();
  if (vault) {
    approveLink.href = `obsidian://open?vault=${encodeURIComponent(vault)}`;
    approveLink.removeAttribute("aria-disabled");
    approveLink.textContent = `Open “${vault}” in Obsidian`;
  } else {
    approveLink.href = "#";
    approveLink.setAttribute("aria-disabled", "true");
    approveLink.textContent = "Name your vault on the previous step first";
  }
}

function renderFolders(): void {
  foldersExamples.replaceChildren(
    ...BUILT_IN_RULES.flatMap((rule, i) => {
      const code = document.createElement("code");
      code.textContent = `${rule.subfolder}/`;
      const sep =
        i === 0 ? [] : [document.createTextNode(i === BUILT_IN_RULES.length - 1 ? " and " : ", ")];
      return [...sep, code];
    }),
  );
}

/** A keycap, or nothing when the shortcut is unbound. */
function renderKey(slot: HTMLElement, raw: string | null): void {
  if (!raw) {
    slot.replaceChildren();
    return;
  }
  const kbd = document.createElement("kbd");
  kbd.className = "keycap";
  kbd.textContent = prettifyShortcut(raw);
  slot.replaceChildren(kbd);
}

async function renderShortcuts(): Promise<void> {
  let keys: Shortcuts = { popup: null, fullView: null };
  try {
    keys = shortcutsFrom(await browser.commands.getAll());
  } catch {
    // No answer is the same as no binding: say where to set one.
  }
  renderKey(popupKey, keys.popup);
  renderKey(fullViewKey, keys.fullView);
  const unbound = [keys.popup ? null : "the popup", keys.fullView ? null : "the full view"].filter(
    (name): name is string => name !== null,
  );
  shortcutNote.hidden = unbound.length === 0;
  if (unbound.length > 0) {
    const where = IS_CHROME
      ? "chrome://extensions/shortcuts"
      : "about:addons → the gear menu → Manage Extension Shortcuts";
    shortcutNote.textContent = `No shortcut is set for ${unbound.join(" or ")}. Pick one at ${where}.`;
  }
}

vaultInput.addEventListener("input", () => {
  updateVaultWarning();
  updateNextEnabled();
  refreshApproveLink();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void saveSettings({ obsidianVault: vaultInput.value.trim() });
  }, 400);
});

function step(offset: number): void {
  const steps = visibleSteps(selectedDestination());
  const next = steps[steps.indexOf(currentStep) + offset];
  if (next) showStep(next);
}

backBtn.addEventListener("click", () => step(-1));
nextBtn.addEventListener("click", () => step(1));

/** What Done persists, and what leaving for the bridge setup persists too. */
async function finish(): Promise<void> {
  await saveSettings({
    clipDestination: selectedDestination(),
    obsidianVault: vaultInput.value.trim(),
    onboardingComplete: true,
  });
}

// The bridge link opens Settings in this tab: the walkthrough is over once the
// person has chosen to go there, so it is finished first rather than left to
// greet them again.
bridgeLink.addEventListener("click", (e) => {
  e.preventDefault();
  void (async () => {
    await finish();
    window.location.assign(bridgeLink.href);
  })();
});

doneBtn.addEventListener("click", async () => {
  doneBtn.disabled = true;
  await finish();
  try {
    const current = await browser.tabs.getCurrent();
    if (current?.id !== undefined) {
      await closeOwnPage(current.id);
      return;
    }
  } catch {
    // fall through to close()
  }
  window.close();
});

function applyTargetCopy(): void {
  if (!IS_CHROME) return;
  const ffStep3 = document.getElementById("step3-firefox");
  const chromeStep3 = document.getElementById("step3-chrome");
  const ffHelp = document.getElementById("firefoxStep3Help");
  if (ffStep3) ffStep3.hidden = true;
  if (ffHelp) ffHelp.hidden = true;
  if (chromeStep3) chromeStep3.hidden = false;
}

/** Same inline-SVG fetch the popup, full view and Settings headers use. */
async function loadLogoMark(): Promise<void> {
  const logoMark = document.getElementById("logo-mark");
  if (!logoMark) return;
  try {
    const res = await fetch(browser.runtime.getURL("icons/logo-mark.svg"));
    if (!res.ok) return;
    const doc = new DOMParser().parseFromString(await res.text(), "image/svg+xml");
    const svg = doc.documentElement;
    if (svg && svg.nodeName.toLowerCase() === "svg") {
      logoMark.replaceChildren(document.importNode(svg, true));
    }
  } catch (err) {
    console.warn("[tabglutton] logo load failed", err);
  }
}

async function init(): Promise<void> {
  applyTargetCopy();
  void loadLogoMark();
  void renderShortcuts();
  const settings = await loadSettings();
  for (const radio of destinationRadios) {
    radio.checked = radio.value === settings.clipDestination;
  }
  vaultInput.value = settings.obsidianVault;
  // A stored file destination is only real while the grant behind it is, and
  // that grant can be taken back from the browser's own extension settings.
  // Rendering it as a working choice would send the user out of onboarding into
  // a destination whose every clip fails — and re-selecting the already-checked
  // radio fires no `change`, so they would have no way to ask for it back.
  // Revert, say why, and persist: the radio is then unchecked and clickable.
  // Seen to be missing, not merely unconfirmed: this branch writes, and a
  // `permissions.contains` that threw is not grounds for rewriting the
  // destination the user chose. See `downloadsGrant`.
  if (settings.clipDestination === "file" && (await downloadsGrant()) === "missing") {
    selectObsidian();
    setDownloadsWarning(DOWNLOADS_REVOKED);
    await saveSettings({ clipDestination: "obsidian" });
  }
  applyDestination();
  updateVaultWarning();
  renderFolders();
  refreshApproveLink();
  showStep("welcome");
}

void init();
