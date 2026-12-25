// Wire contract for the agent bridge (see docs/BRIDGE.md). Imported by BOTH the
// extension background and the Gullet sidecar, so it must stay pure: no
// `browser.*`, no Bun, no DOM. WebCrypto is the one ambient dependency and is
// present in every runtime that speaks this protocol.
//
// One JSON object per WebSocket frame — the frame is the delimiter, so no
// newline framing is needed on top of it.

// The one import, and it stays pure by the rule above: shared so an agent's
// vault override is rejected for exactly the reasons the options page warns
// about, rather than by a second, drifting copy of the same rules.
import { sanitizePathSegment } from "./path-segment.js";
import { vaultWarningFor } from "./vault-warning.js";

// Protocol 3 binds the token proof to the endpoint and the role it is presented
// as (see deriveProof). It is a hard cut with no negotiated downgrade, because
// the whole point of the change is that a protocol-2 proof is relayable and a
// fallback would keep that reachable — an attacker who can imitate the marker
// can also claim to be old. Protocol 2 made tabs_list's default limit and
// tab_clip's vault override mandatory on both ends.
export const BRIDGE_PROTO = 3;

/**
 * Chosen by elimination rather than by liking the number (2026-07-29). Three
 * axes have to be clear at once, and most of this neighbourhood fails one:
 *
 * 1. **IANA.** 4589/tcp is unassigned. From 4590 up is a dense block of 3GPP2
 *    registrations (`rid`, `l3t-at-an`, the `ias-*` family), so this is the top
 *    of a real gap, not a hole waiting to be filled. `nmap-services` has no
 *    4589/tcp entry, and GRC's database documents no application or malware.
 * 2. **Browser blocklists.** Neither Chromium's `kRestrictedPorts`
 *    (`net/base/port_util.cc`) nor Gecko's `gBadPortList`
 *    (`netwerk/base/nsIOService.cpp`) contains it. A blocked port would fail
 *    the probe outright with no useful error, so this one is worth rechecking
 *    if the port ever moves.
 * 3. **Developer convention**, which is what actually bites on loopback and
 *    which no registry covers. Measured as GitHub code-search frequency for
 *    `localhost:<port>`: the floor across 4574-4589 is 250-600 hits, while a
 *    real convention is orders of magnitude above it (3000 is 1.6M, 8080 590k,
 *    5173 574k, 4200 149k, 4321 28k, 4444 10k, 4567 7k). No 458x port is a
 *    convention.
 *
 * Frequency alone hides single tools, though, and that is what moved this off
 * its original 4588: those hits were dominated by **floci-gcp**, a local GCP
 * emulator (166 stars, May 2026, active) whose sole service port is 4588.
 * 4589's comparable count is an incoherent long tail with nothing defaulting
 * to it.
 *
 * Do not "fix" a future collision by shifting a few ports down. Legacy
 * LocalStack allocated **4567-4587 contiguously**, one port per AWS service
 * (4584 is Step Functions, hence the LocalStack demos that surface when you
 * search it), plus 4592/4593/4597. 4588 and 4589 are the two ports above that
 * block, which is why they were free — everything below is busier, not quieter.
 */
export const DEFAULT_BRIDGE_PORT = 4589;

/**
 * Ordered, append-only ports used by automatic discovery. The first entry is
 * the historical default, so a normal one-sidecar install stays where it was.
 *
 * Verified 2026-08-01: every entry is unassigned by IANA, absent from both
 * Chromium's and Gecko's restricted-port lists, and below the default Linux
 * and macOS ephemeral ranges. No unassigned port is guaranteed free; the list
 * is deliberately small because this is deterministic discovery, not a scan.
 * Add future candidates at the end so independent upgrades keep agreeing on
 * which compatible hub wins.
 */
export const BRIDGE_PORT_CANDIDATES = [4589, 20317, 17483, 27613, 24193] as const;

/**
 * Where Gullet keeps its global settings, under `$XDG_CONFIG_HOME` (or
 * `~/.config`). Shared because the options page renders the setup command that
 * *creates* this file while `gullet/src/config.ts` is what reads it — the two
 * must agree exactly, and renaming either one otherwise typechecks cleanly
 * while silently breaking the only documented way to install a token.
 */
export const CONFIG_DIR_NAME = "tabglutton";
export const DEFAULT_TOKEN_FILE_NAME = "token";

/**
 * Marker Gullet returns on any non-upgrade request, so a probe can tell "the
 * sidecar is here" from "something else owns this port". Both are HTTP
 * responses and used to be indistinguishable, which is the whole problem: see
 * `probePort` in bridge-client for what dialling a stranger costs.
 *
 * Sent as both a header and a body prefix. The header is what the probe reads;
 * the body is the fallback for any context where response headers come back
 * filtered, and doubles as the human answer for someone who loads the port in
 * a tab. Neither is a disclosure: Gullet sets no CORS headers, so a web page
 * cannot read either one, and a local process could already tell a listener is
 * here by connecting to it.
 */
export const BRIDGE_PROBE_HEADER = "x-tabglutton-bridge";
export const BRIDGE_PROBE_MARKER = "tabglutton-bridge";
export const BRIDGE_PROBE_BODY_PREFIX = `${BRIDGE_PROBE_MARKER}/${BRIDGE_PROTO}`;

export type BridgeProbeIdentity = "compatible" | "incompatible" | "foreign";

/** Classify an HTTP probe without ever WebSocket-dialling an unidentified port. */
export function classifyBridgeProbe(
  protocolHeader: string | null,
  body: string,
): BridgeProbeIdentity {
  if (protocolHeader !== null) {
    return protocolHeader.trim() === String(BRIDGE_PROTO) ? "compatible" : "incompatible";
  }
  if (body.startsWith(BRIDGE_PROBE_BODY_PREFIX)) return "compatible";
  if (body.startsWith(BRIDGE_PROBE_MARKER)) return "incompatible";
  return "foreign";
}

/** Put a proven recent automatic port first without changing canonical order. */
export function orderedBridgePortCandidates(lastPort?: number): number[] {
  const canonical = [...BRIDGE_PORT_CANDIDATES];
  if (lastPort === undefined || !BRIDGE_PORT_CANDIDATES.some((port) => port === lastPort)) {
    return canonical;
  }
  return [lastPort, ...canonical.filter((port) => port !== lastPort)];
}

/**
 * A port the sidecar could actually listen on: below 1024 needs root to bind
 * and 65535 is the ceiling. Both ends validate the user's port — the options
 * page falls back to the default, Gullet refuses to start — so the rule itself
 * lives here rather than being spelled out twice.
 */
export function isBridgePort(value: number): boolean {
  return Number.isInteger(value) && value >= 1024 && value <= 65535;
}

/**
 * The ports an election may use: the single configured port if there is one, the
 * canonical list otherwise, deduped and reduced to ports that can be bound.
 *
 * Three sidecar call sites resolve this — the Supervisor's election, a detached
 * hub's own bind sweep, and the parent watching for the hub it just spawned —
 * and they have to agree exactly. A hub that binds a candidate its parent is not
 * watching is indistinguishable, from the parent, from a spawn that never came
 * up at all.
 */
export function bridgePortCandidates(
  fixed: number | undefined,
  override?: readonly number[],
): number[] {
  const source = fixed === undefined ? (override ?? BRIDGE_PORT_CANDIDATES) : [fixed];
  return [...new Set(source)].filter(isBridgePort);
}

export const BRIDGE_HEARTBEAT_MS = 20_000;

/**
 * Heartbeat cadence while no agent session is attached to the hub — see
 * `sessions` on the hello-ack for what that means and why it exists.
 *
 * It has to sit comfortably above *both* engines' background-idle timeouts
 * (~30s), because on Chrome a WebSocket message is itself activity: a beat every
 * 20s into an idle detached hub's browser connection would reset the MV3 idle
 * timer forever and pin the service worker for nobody, which is the exact cost
 * the entitlement exists to avoid. Five minutes is far past that line while
 * still noticing a hung browser eventually. The resolution loss is bounded and
 * deliberate: a hub with no session has nothing in flight to protect, and the
 * fast cadence is restored the instant one attaches.
 */
export const BRIDGE_IDLE_HEARTBEAT_MS = 5 * 60_000;

export const BRIDGE_REQUEST_TIMEOUT_MS = 45_000;
/**
 * Deadline for the token exchange, measured from the socket *opening*. By then
 * both ends are connected and the remaining work is two SHA-256 digests over
 * loopback, so this is generous.
 */
export const BRIDGE_HANDSHAKE_TIMEOUT_MS = 5_000;

/**
 * Deadline for the dial itself — getting a socket open at all. Deliberately
 * enormous next to the handshake, because a connect is not ours to schedule.
 *
 * Gecko delays reconnects to an endpoint that has been refusing
 * (`network.websocket.delay-failed-reconnects`), and applies that delay *before*
 * issuing the TCP connect — so the socket sits in CONNECTING with nothing for
 * `lsof` to see, and any deadline shorter than the delay aborts every attempt
 * before it can land. Both earlier values were shorter and both wedged the
 * bridge completely: verified on Zen against a sidecar answering `curl` in
 * 0.47ms with a 101, while the extension dialled and timed out at a flat 25s
 * forever. The tell that it is this and not a dead server: the browser reaches
 * the same port fine over plain HTTP (`http://127.0.0.1:4588/` renders Gullet's
 * 403), and the timeout is suspiciously *constant* — a real connect failure
 * varies, a deadline does not.
 *
 * 120s is twice the worst case the browser can impose, which is worth stating
 * exactly because the number looks arbitrary otherwise. The backoff is
 * `FailDelayManager` in `netwerk/protocol/websocket/WebSocketChannel.cpp`:
 * `kWSReconnectMaxDelay` caps it at 60s, reached by growing x1.5 per failed
 * connect from 200-400ms, so ~14 consecutive failures hit the ceiling. It is
 * measured from the *last* failure, and a successful connect drops the record
 * outright — so it only ever bites a bridge that has been dialling an empty port
 * for minutes, which is what BridgeClient's probe now avoids.
 *
 * What this bounds, then, is the pathological socket that neither opens nor
 * errors at all, which would otherwise pin the client in "connecting" for the
 * life of the page. Every other path resolves long before it.
 */
export const BRIDGE_DIAL_TIMEOUT_MS = 120_000;

/**
 * How long a tool call waits for a browser to dial in before giving up on one.
 * Must exceed the extension's reconnect period *with real margin*: its
 * background page can be suspended when a session starts, and a suspended page
 * only redials when the alarm wakes it, so a call can legitimately arrive a
 * full period before there is any socket. Answering "no browser is connected"
 * inside that window reports a scheduling artefact as a missing browser.
 *
 * 45s = one 30s alarm period plus the slop that sits on top of it, none of
 * which is small at this project's scale: alarm delivery jitter, waking and
 * re-running `init()` over ~1000 tabs on the page's single thread, then
 * probe + dial + handshake. The previous 35s left 5s for all of that and lost
 * the race often enough that "first call fails, immediate retry succeeds" was
 * the observed session-start signature. The awake path does not need the
 * margin at all — `IDLE_PROBE_MS` in bridge-client typically lands the
 * connect within a few seconds — so the full wait is only ever served when
 * the page really was suspended, or no browser is running.
 */
export const BRIDGE_CONNECT_WAIT_MS = 45_000;

export type BridgeBrowser = "firefox" | "chrome";

export type BridgeErrorCode =
  | "unauthorized"
  | "bad-request"
  | "not-found"
  | "tab-discarded"
  | "extract-failed"
  /**
   * The page was read, and carried too little to be a clip — most often a bot
   * check served at the address the tab was parked at (`src/clip-guard.ts`).
   * Distinct from "extract-failed" because the remedy is a person clearing the
   * challenge, not anything the agent can retry into. Purely additive: codes
   * cross the wire as opaque strings that Gullet forwards rather than switches
   * on, so an older sidecar prints this one unchanged and BRIDGE_PROTO holds.
   */
  | "thin-content"
  | "vault-missing"
  /** A tab the user routes to Zotero, which could not be read or saved there. */
  | "zotero-failed"
  | "unsupported"
  /** The capability exists but the user has not switched it on. Distinct from
   * "unsupported" on purpose: this one has a fix the agent can tell them. */
  | "not-enabled"
  | "no-connection"
  | "ambiguous-target"
  | "timeout"
  | "internal";

export interface BridgeError {
  code: BridgeErrorCode;
  message: string;
}

// --- Handshake -------------------------------------------------------------
//
// The shared token is never put on the wire. Each side proves it knows the
// token by hashing it with a nonce the *other* side chose:
//
//   server → challenge { serverNonce }
//   client → hello     { proof: H(token, serverNonce), clientNonce, identity }
//   server → hello-ack { proof: H(token, clientNonce), connectionId }
//
// A hostile page that manages to open the socket cannot answer the challenge,
// and the extension refuses to talk to a server that cannot answer in return.

/**
 * What this extension can do that an older one silently could not, advertised
 * on the hello so Gullet can refuse a call an older extension would answer
 * wrongly instead of bumping BRIDGE_PROTO (docs/BRIDGE.md §Wire protocol).
 *
 * `tab_clip.collection`: `tab_clip` honours `collection`. An older extension's
 * parser ignores unknown keys, so it would file the paper into the setting's
 * collection and report success.
 */
export const TAB_CLIP_COLLECTION_CAPABILITY = "tab_clip.collection";
/**
 * `tabs_list.domain`: `tabs_list` honours `domain`. An older extension ignores
 * it and applies `limit` to the unfiltered backlog, so the tabs it returns are
 * a page cut from the wrong set, with a `matched` count Gullet cannot redo.
 */
export const TABS_LIST_DOMAIN_CAPABILITY = "tabs_list.domain";
/**
 * `digest_report.routes`: `digest_report` takes the five route fates (`track`,
 * `readwise` (`read` since 0.6.1), `note`, `close`, `could-not-read`) with
 * `topic`, `try`, `due` and `readwise`, answers `routesDue` (always empty since 0.6.0, when lines began
 * to wait for the user), and `digest_mirror` records each line's outcome. An older extension knows four other fates and would store a
 * close-only report with no route at all.
 */
export const DIGEST_ROUTES_CAPABILITY = "digest_report.routes";
/**
 * `digest_report.read`: the reading fate is `read`, with `savedTo` naming the
 * app, and `tabs_list` says where the user's reading goes (`readingList`). An
 * older extension knows it as `readwise`, for that one app: Gullet translates
 * (`toReadwiseItem`) rather than refusing the report.
 */
export const DIGEST_READ_CAPABILITY = "digest_report.read";
export const EXTENSION_CAPABILITIES: readonly string[] = [
  TAB_CLIP_COLLECTION_CAPABILITY,
  TABS_LIST_DOMAIN_CAPABILITY,
  DIGEST_ROUTES_CAPABILITY,
  DIGEST_READ_CAPABILITY,
];

/**
 * What this Gullet serves when the extension asks, advertised on the hello-ack.
 * The same rule in the other direction: the extension never sends a hub method
 * the hub did not name, because an older hub drops the frame without answering.
 *
 * `digest_lines`: write, replace and remove a digest's lines on the user's
 * approval.
 *
 * `digest_lines.read`: it takes `read` lines too. An older one refuses the
 * whole request over one, so the extension does not send it.
 */
export const DIGEST_READ_LINES_CAPABILITY = "digest_lines.read";

/**
 * The apps Gullet saves pages to itself, on the user's press. This list and one
 * `SaveService` in gullet/src/save-services.ts are all an app is: Settings, the
 * panel, the wire and the stored key are driven by the id. See docs/BRIDGE.md
 * §Save services.
 */
export const SAVE_SERVICES = {
  readwise: { name: "Readwise", keyUrl: "https://readwise.io/access_token" },
} as const satisfies Record<string, { name: string; keyUrl: string }>;
export type SaveServiceId = keyof typeof SAVE_SERVICES;
export const SAVE_SERVICE_IDS = Object.keys(SAVE_SERVICES) as SaveServiceId[];

export function isSaveServiceId(value: unknown): value is SaveServiceId {
  return (SAVE_SERVICE_IDS as readonly unknown[]).includes(value);
}

/** What a hub that can save to `service` advertises: `save_service`, and `reading` on `digest_lines`. */
export function saveServiceCapability(service: SaveServiceId): string {
  return `save_service.${service}`;
}

export const GULLET_CAPABILITIES: readonly string[] = [
  "digest_lines",
  DIGEST_READ_LINES_CAPABILITY,
  ...SAVE_SERVICE_IDS.map(saveServiceCapability),
];

export interface ChallengeMessage {
  type: "challenge";
  proto: number;
  server: string;
  nonce: string;
}

export interface HelloMessage {
  type: "hello";
  proto: number;
  browser: BridgeBrowser;
  extVersion: string;
  label: string;
  nonce: string;
  proof: string;
  /**
   * Who is dialling. Absent means "browser", which is what the extension always
   * is and always omits. The other value is used only between Gullet processes:
   * the one that binds the port serves the browser, and later ones attach as
   * peers rather than dying, so several agent sessions share one connection.
   * Everything after the handshake differs by role, so it has to be settled
   * inside it.
   *
   * `"probe"` is a peer that only wants the answer to "are you mine?". It
   * completes the same mutual proof and is then closed, without ever being
   * counted as a session — because a caller asking that question is not one, and
   * counting it would flap the browser's keepalive entitlement and reset a hub's
   * idle clock every time anyone looked at it.
   */
  role?: "browser" | "peer" | "probe";
  /**
   * The attaching sidecar's own version, sent only by peers. `proto` settles
   * whether two ends can speak at all; this settles which of two that *can*
   * should be the one still running. It matters only once a hub can outlive the
   * session that spawned it: a detached hub started before an upgrade would
   * otherwise keep serving old code to every new session for as long as sessions
   * kept arriving, since each one resets its idle clock. So a hub older than the
   * peer attaching to it retires instead — see RETIRING_FOR_NEWER_PEER.
   */
  gullet?: string;
  /**
   * The extension's EXTENSION_CAPABILITIES. Absent means none: an older
   * extension sends no list, and an older hub ignores this field.
   */
  capabilities?: string[];
}

/**
 * Prefix of the `hello-error` an outdated hub sends before shutting down.
 *
 * A marker in a human-readable message, not a control signal: the peer needs no
 * special handling, because a refused attachment already falls through to the
 * same round's binding sweep, which finds the port this hub is in the middle of
 * releasing. It exists so the reason is greppable in a log and assertable in a
 * test — "the hub stood aside for me" and "the hub refused me" produce identical
 * behaviour and would otherwise be indistinguishable after the fact.
 */
export const RETIRING_FOR_NEWER_PEER = "retiring-for-newer-peer";

/**
 * Compare two dotted numeric versions, the shape this project actually emits
 * (`major.minor.patch`, plus `sign:dev`'s fourth build counter).
 *
 * A version with any non-numeric component is unreadable, and an unreadable one
 * compares as **equal** rather than being coerced into an ordering. That is the
 * only safe direction for the single thing this decides: whether a running hub
 * should shut itself down for an arriving peer. Coercing the unreadable part to
 * zero looks harmless and is not — it makes `1.0.0-beta.2` parse as a *fourth*
 * component and outrank `1.0.0`, so a prerelease would retire the release.
 *
 * The arguments are typed `string` and one of them is not: `gullet` on the hello
 * is JSON off a socket, and `parseMessage` narrows the frame's `type` and
 * nothing else. A number there reached `value.split` and threw out of
 * `completeHandshake` — after the handshake reaper had been disarmed, so the
 * socket then sat open forever with nothing left to close it. Not a string is
 * the most unreadable a version gets, and gets the answer that already exists
 * for unreadable.
 */
export function compareGulletVersions(a: string, b: string): number {
  const parts = (value: string): number[] | null => {
    if (typeof value !== "string") return null;
    const components = value.split(".");
    // Whole-component digits, because `parseInt` stops at the first non-digit
    // and would read "0-beta" as a perfectly good 0 — which is the coercion this
    // function exists to refuse.
    if (!components.every((part) => /^\d+$/.test(part))) return null;
    const numbers = components.map(Number);
    return numbers.every((n) => Number.isSafeInteger(n)) ? numbers : null;
  };
  const left = parts(a);
  const right = parts(b);
  if (!left || !right) return 0;
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export interface HelloAckMessage {
  type: "hello-ack";
  proto: number;
  connectionId: string;
  proof: string;
  /**
   * Agent sessions this hub is currently serving — see SessionsMessage.
   *
   * **Absent means "assume one".** A hub old enough not to send it is one whose
   * lifetime *is* an agent session, so a connection to it was already proof of
   * entitlement; reading the missing field as zero would switch the keepalive
   * off against exactly the hubs that need it most.
   */
  sessions?: number;
  /** The hub's GULLET_CAPABILITIES. Absent means none: an older hub sends no list. */
  capabilities?: string[];
}

/**
 * How many agent sessions the hub is serving, sent on every transition through
 * zero. This is the extension's entitlement to hold its background page awake.
 *
 * A session-scoped hub is spawned by an agent harness and dies with it, so a
 * live socket was itself proof that somebody was waiting on the browser — which
 * is what justified `KEEPALIVE_PING_MS` pinning the event page. A **detached**
 * hub outlives every session, so that proof is gone: staying connected around
 * the clock would mean never suspending, spending wakeups on nobody. The hub
 * knows the answer (it counts its attached peers, plus its own MCP half when it
 * has one) and says so; the extension keeps the page awake only while the count
 * is above zero, and otherwise lets itself suspend and redial on the next wake.
 *
 * Deliberately a count rather than a flag: it costs the same and it is the
 * number a user staring at a bridge that will not stay connected wants to see.
 */
export interface SessionsMessage {
  type: "sessions";
  count: number;
}

export interface HelloErrorMessage {
  type: "hello-error";
  error: BridgeError;
}

export interface RequestMessage {
  type: "request";
  id: string;
  method: BridgeWireMethod;
  params: unknown;
}

/** The extension asking the hub for something: `RequestMessage` the other way round. */
export interface HubRequestMessage {
  type: "request";
  id: string;
  method: BridgeHubMethod;
  params: unknown;
}

export interface ResponseMessage {
  type: "response";
  id: string;
  result?: unknown;
  error?: BridgeError;
}

export interface PingMessage {
  type: "ping";
  t: number;
}

export interface PongMessage {
  type: "pong";
  t: number;
}

export type ServerMessage =
  | ChallengeMessage
  | HelloAckMessage
  | HelloErrorMessage
  | RequestMessage
  | ResponseMessage
  | SessionsMessage
  | PingMessage
  | PongMessage;

export type ClientMessage =
  | HelloMessage
  | HubRequestMessage
  | ResponseMessage
  | PingMessage
  | PongMessage;

export type BridgeMessage = ServerMessage | ClientMessage;

/**
 * Which end of the handshake, and as what, a proof is being presented. Part of
 * the hashed material, so a proof minted for one of these can never be spent as
 * another — see deriveProof.
 */
export type ProofRole = "browser" | "peer" | "probe" | "server";

/**
 * Hex SHA-256 over the token, the other side's nonce, **and the channel**: the
 * role the prover is claiming and the loopback port the proof is being
 * presented at. Both sides derive it identically.
 *
 * The channel binding is the whole of protocol 3, and it exists because without
 * it the mutual proof was **relayable**. Proto 2 hashed only the token and the
 * nonce, in one direction-agnostic function, and every honest client proves
 * first, on demand, to anything that answers the marker probe. So a local
 * process that knew no token could bind a free candidate port, wait for the
 * extension's rotation or a sidecar's election sweep to dial it, forward the
 * *real* hub's challenge nonce as its own, and replay the answer to that hub as
 * a peer hello. Measured against the real Hub: full tool access — list, read,
 * clip, close — plus a `gullet` version high enough to retire a detached hub and
 * take its port for good. SECURITY-REVIEW.md carries the exploit and the
 * before/after.
 *
 * Binding the port is what breaks it: the honest client's proof names the port
 * it dialled, which is the attacker's, and the hub only accepts one naming its
 * own. Binding the role is cheaper still and independently worth it — a relayed
 * browser proof can never be spent as a peer, so any future gap in the port
 * binding degrades to impersonating a browser rather than owning the tool
 * surface. Direction alone would not have been enough: the extension and the
 * attacker are both *clients*, so a client/server split leaves the relay intact.
 *
 * Token and nonce are both length-prefixed. The token always was — without it
 * ("a:b", "c") and ("a", "b:c") hash the same bytes — and the nonce joins it now
 * that two more fields follow it, because the nonce is the one piece of this
 * that arrives off the wire from the other side. `role` comes from a closed set
 * and `port` is digits, so neither can carry a separator.
 */
export async function deriveProof(
  token: string,
  nonce: string,
  role: ProofRole,
  port: number,
): Promise<string> {
  const material = `${token.length}:${token}:${nonce.length}:${nonce}:${role}:${port}`;
  const bytes = new TextEncoder().encode(material);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return toHex(new Uint8Array(digest));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/** Constant-time-ish string compare, so proof checks don't leak by timing. */
export function proofsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function randomNonce(): string {
  return randomHex(16);
}

/** Tokens are shown to the user and pasted into a config file — keep them typable. */
export function generateToken(): string {
  return randomHex(24);
}

// --- Methods ---------------------------------------------------------------

export const BRIDGE_METHODS = [
  "tabs_list",
  "tabs_load",
  "tab_read",
  "tab_clip",
  "tabs_close",
  "undo_close",
  "digest_report",
  "zotero_attach_pdf",
] as const;

export type BridgeMethod = (typeof BRIDGE_METHODS)[number];

export function isBridgeMethod(value: unknown): value is BridgeMethod {
  return typeof value === "string" && (BRIDGE_METHODS as readonly string[]).includes(value);
}

/**
 * Methods the sidecar issues on its own behalf, which are deliberately **not**
 * agent tools.
 *
 * `BRIDGE_METHODS` doubles as Gullet's MCP routing table (`route` in
 * gullet/src/tools.ts admits exactly the names it holds), so anything added
 * there becomes callable by a model. `clip_confirm` must not be: it writes into
 * the user's clip memory, and the one thing that gives the `verified` state its
 * meaning is that only a filesystem check can produce it. An agent able to
 * assert it could mark a page as provably filed by saying so.
 *
 * A separate list keeps that distinction structural rather than a guard someone
 * later reads as redundant, and leaves `route`'s "the method list is the tool
 * list" invariant literally true.
 *
 * `digest_mirror` is the same kind of fact: whether a digest's note reached the
 * disk, which only Gullet — the party that wrote it — can say. A model able to
 * send it could mark a note written that never was, and switch off the retry a
 * failed mirror earns.
 */
export const BRIDGE_SIDECAR_METHODS = ["clip_confirm", "digest_mirror"] as const;

export type BridgeSidecarMethod = (typeof BRIDGE_SIDECAR_METHODS)[number];

/** Every method that may cross the wire, whoever is entitled to send it. */
export type BridgeWireMethod = BridgeMethod | BridgeSidecarMethod;

export function isBridgeWireMethod(value: unknown): value is BridgeWireMethod {
  return (
    isBridgeMethod(value) ||
    (typeof value === "string" && (BRIDGE_SIDECAR_METHODS as readonly string[]).includes(value))
  );
}

/**
 * Methods the hub serves to the extension, and to nothing else: a peer's frames
 * go to another parser, and none of these is an agent tool.
 */
export const BRIDGE_HUB_METHODS = ["digest_lines", "save_service"] as const;
export type BridgeHubMethod = (typeof BRIDGE_HUB_METHODS)[number];

/**
 * How well a page's filing is known, for a page the extension remembers filing.
 *
 * - `launched` — the handoff was made without error. That is all it is. A
 *   refused `obsidian://` launch is indistinguishable from a taken one from
 *   inside the browser (docs/ENGINEERING.md §Clip verification), so this is a
 *   record of intent, and the label for it is "clipped" — never "in your vault".
 * - `verified` — something that can see the filesystem saw the note. Two parties
 *   can say so, and both are already trusted for exactly this: the browser, for
 *   a download it watched reach `state: "complete"`, and Gullet, whose vault
 *   check is what `confirmedBy: "gullet"` means.
 *
 * Neither state says anything about **now**. A note can be moved or deleted the
 * minute after it is written, and nothing watches for that.
 */
export type ClipMark = "launched" | "verified";

/**
 * Tell the extension a clip it recorded as `launched` was found on disk.
 *
 * The verdict exists in Gullet and nowhere else — the browser cannot see a
 * vault — and before this it was spent on the close decision and then thrown
 * away, leaving the extension permanently unable to distinguish its two states
 * for the destination where the distinction matters most.
 *
 * Identified by the clipped page's URL rather than by the note path: the
 * extension keys its memory by normalized URL, and the path is a fact about a
 * file that `obsidian://new`'s no-overwrite numbering may already have changed.
 */
export interface ClipConfirmParams {
  url: string;
}

export function parseClipConfirmParams(raw: unknown): ClipConfirmParams {
  const url = asRecord(raw)?.url;
  if (typeof url !== "string" || !url.trim()) badRequest("url must be a non-empty string");
  return { url };
}

/**
 * One tab as an agent sees it. Every field that is false or unknown is
 * **omitted**, not sent — this object is repeated once per tab into a model's
 * context, and on a real backlog the boilerplate outweighed the signal:
 * measured over 874 tabs, `discarded`/`hidden`/`active`/`pinned` cost 17.6% of
 * a 306 KB listing while carrying eleven true values between them. Absent means
 * false; absent `lastAccessed` means the browser did not report one.
 */
export interface BridgeTab {
  id: number;
  title: string;
  url: string;
  /** Epoch ms of last activation. Omitted when the browser does not report it. */
  lastAccessed?: number;
  /** Unloaded tab — `tab_read`/`tab_clip` cannot run a content script in it. */
  discarded?: boolean;
  pinned?: boolean;
  active?: boolean;
  windowId: number;
  index: number;
  /**
   * Firefox only: hidden with `tabs.hide`, by another extension. Not a Zen
   * workspace — other workspaces' tabs are absent from `tabs.query` entirely.
   */
  hidden?: boolean;
  /**
   * Present only when this page has been clipped before, from any tab and in any
   * earlier session — the extension keys its clip memory by normalized URL, so a
   * newsletter link and a chat link to one article share a mark. Absent means
   * "not remembered", which is not the same as "never filed": the memory is
   * capped, and a page filed before Tabglutton learned to remember has no entry.
   *
   * Read it as a reason to skip a `tab_read`, not as a licence to close: it says
   * a note was written, never that one is on disk right now. See {@link ClipMark}.
   */
  clipped?: ClipMark;
  /**
   * Present on a duplicate: the id of the tab holding the same page that Dedup
   * would keep (pinned, then active, then the clean address, then the most
   * recent). Computed over the whole listing before `query` and `limit`, so the
   * keeper may fall outside the tabs returned. Keepers carry nothing, and
   * absent means "not known to be a duplicate", which an older extension never
   * says.
   */
  dupOf?: number;
  /**
   * Epoch ms Tabglutton first saw this page opened, from its page ledger, keyed
   * by normalized URL: the first time across every tab that showed the page,
   * not necessarily this tab's birth. Omitted when unknown, which is every page
   * open before Tabglutton began recording and any tab the browser restored.
   */
  openedAt?: number;
  /**
   * The address of the tab that opened this page, as a listing shows URLs
   * (tracking params dropped, clipped). Page-written. Omitted when unknown or
   * when nothing opened it (a new tab, a bookmark, a typed address).
   */
  openedFrom?: string;
}

/**
 * - `recent` (default): most recently accessed first. The triage order, and the
 *   one that makes `limit` mean something — the truncated tail is the tabs the
 *   user touched longest ago, not an arbitrary slice.
 * - `oldest`: the reverse, for finding stale tabs directly.
 * - `window`: browser order (window, then position), which is what the user sees.
 */
export type TabsListSort = "recent" | "oldest" | "window";

/**
 * Default ceiling on tabs returned. A listing is the one bridge result whose
 * size scales with the user's backlog, and it lands whole in a model's context:
 * 874 tabs came back as 306 KB and blew past the client's tool-result limit, so
 * the agent got nothing at all. Truncating is strictly better than that — and
 * always reported, via `matched` and `truncated`, so an agent can see it did not
 * get everything and narrow with `query` instead of guessing.
 */
export const TABS_LIST_DEFAULT_LIMIT = 200;

/** Ceiling on an explicit `limit`. Above this a listing is not triage material. */
export const TABS_LIST_MAX_LIMIT = 2000;

/**
 * Default ceiling on `groupBy: "domain"` rows, which is much tighter than the
 * tab default because a domain histogram has a long, uninformative tail. A real
 * 874-tab backlog held 298 distinct domains, and everything past roughly the
 * fiftieth was a single tab — 250 rows of noise around the ~20 that describe the
 * backlog. `domains` still reports the true count, so the tail is visible
 * without being spelled out.
 */
export const TABS_LIST_DEFAULT_GROUP_LIMIT = 50;

export interface TabsListParams {
  /** Default "all": every window. "current-window" narrows to the focused one. */
  scope?: "all" | "current-window";
  /** Firefox: include tabs hidden with `tabs.hide`. Default true. Zen's other workspaces are absent, not hidden. */
  includeHidden?: boolean;
  /**
   * Case-insensitive filter over title and URL. Whitespace splits it into terms
   * that must **all** match, in either field — "github pull" finds a PR tab
   * whose title says "Pull request" and whose URL says github.com.
   */
  query?: string;
  /**
   * Only tabs on this host, as `groupBy: "domain"` names it (`tabDomain`): an
   * exact match, so `x.com` is not netflix.com and `github.com` is not
   * gist.github.com. A leading `www.` and letter case are ignored.
   */
  domain?: string;
  /** Max tabs (or domain groups) returned. Default {@link TABS_LIST_DEFAULT_LIMIT}. */
  limit?: number;
  /** Default "recent". */
  sort?: TabsListSort;
  /** Return per-domain counts instead of tabs. `sort` and per-tab fields do not apply. */
  groupBy?: "domain";
}

/** `TabsListParams` with every default filled in, as both ends act on it. */
export interface ResolvedTabsListParams extends TabsListParams {
  scope: "all" | "current-window";
  includeHidden: boolean;
  sort: TabsListSort;
  limit: number;
}

/**
 * Where pages to read go, by the user's setting: a note Gullet writes, an app
 * the agent saves to, or (`direct`) an app Gullet saves to once the user approves.
 */
export type ReadingList = { note: string } | { app: string } | { direct: string };

export interface TabsListResult {
  /** Told with the listing, which every digest starts from. Absent from an older extension. */
  readingList?: ReadingList;
  tabs: BridgeTab[];
  /** Tabs matching `query` before `limit` was applied. */
  matched: number;
  /** True exactly when `matched > tabs.length`. Omitted otherwise. */
  truncated?: boolean;
}

/** One domain's share of the backlog, from `tabs_list` with `groupBy: "domain"`. */
export interface TabDomainGroup {
  /** Hostname with a leading `www.` dropped; the scheme for schemeless URLs. */
  domain: string;
  tabs: number;
  /** How many of them are unloaded, so `tabs_load` is needed before reading. */
  discarded: number;
  /** How many are pinned. Omitted when none is, or the extension did not say. */
  pinned?: number;
  /** How many carry `clipped`. Omitted when none does, or the extension did not say. */
  clipped?: number;
  /** Most recent `lastAccessed` in the group. Omitted when none reported one. */
  newest?: number;
}

export interface TabsListGroupResult {
  groups: TabDomainGroup[];
  /** Distinct domains matched, before `limit`. */
  domains: number;
  /** Tabs matched across every domain, including groups `limit` cut. */
  matched: number;
  truncated?: boolean;
}

/**
 * The domain a tab is filed under for `groupBy`. Deliberately the hostname
 * rather than the registrable domain: eTLD+1 needs the Public Suffix List,
 * which is a dependency this protocol module cannot take and a table that goes
 * stale, and for triage `docs.google.com` vs `mail.google.com` is the
 * distinction that matters anyway.
 */
export function tabDomain(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  const host = parsed.hostname;
  if (!host) return parsed.protocol.replace(/:$/, "");
  return host.startsWith("www.") ? host.slice(4) : host;
}

/** All whitespace-separated terms present in the title or the URL, ignoring case. */
export function matchesTabQuery(tab: BridgeTab, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = `${tab.title}\n${tab.url}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function compareTabs(sort: TabsListSort): (a: BridgeTab, b: BridgeTab) => number {
  if (sort === "window") return (a, b) => a.windowId - b.windowId || a.index - b.index;
  return (a, b) => {
    const x = a.lastAccessed;
    const y = b.lastAccessed;
    // A tab with no reported lastAccessed sorts last under *both* time orders:
    // it is unknown, not ancient, and floating unknowns to the head of "oldest"
    // would hand an agent hunting stale tabs a page it knows nothing about. Two
    // unknowns tie, and `sort` is stable, so they keep browser order.
    if (x === undefined || y === undefined) {
      return x === y ? 0 : x === undefined ? 1 : -1;
    }
    return sort === "recent" ? y - x : x - y;
  };
}

/**
 * The `query` and `includeHidden` cut, on its own.
 *
 * Split out of `selectTabs` because `groupBy` needs the same filter but none of
 * the sorting or truncation, and folding it into `selectTabs` meant the grouping
 * path silently skipped it: `tabs_list { query: "x.com", groupBy: "domain" }`
 * counted the whole backlog. Caught against a real 874-tab browser, where the
 * extension was older than Gullet and so did not pre-filter — which is exactly
 * the version skew the second pass exists to cover, so a newer extension would
 * have hidden the bug rather than prevented it. Returns a new array; callers
 * sort it in place.
 */
export function filterTabs(tabs: readonly BridgeTab[], params: TabsListParams): BridgeTab[] {
  const includeHidden = params.includeHidden ?? true;
  const query = params.query?.trim() ?? "";
  const domain = params.domain;
  return tabs.filter(
    (tab) =>
      (includeHidden || tab.hidden !== true) &&
      (domain === undefined || tabDomain(tab.url) === domain) &&
      (query === "" || matchesTabQuery(tab, query)),
  );
}

/**
 * Filter, sort, and truncate a listing. Pure and shared, because it runs
 * **twice**: in the extension, so a backlog never crosses the socket in full,
 * and again in Gullet over the merged results of every connected browser, where
 * a per-browser limit would not be the limit the agent asked for. Running it
 * again also means an older extension that ignores `query` still yields a
 * filtered answer rather than a flood.
 */
export function selectTabs(tabs: BridgeTab[], params: TabsListParams): TabsListResult {
  const matches = filterTabs(tabs, params);
  matches.sort(compareTabs(params.sort ?? "recent"));
  const limit = params.limit ?? TABS_LIST_DEFAULT_LIMIT;
  const result: TabsListResult = { tabs: matches.slice(0, limit), matched: matches.length };
  if (matches.length > result.tabs.length) result.truncated = true;
  return result;
}

/**
 * Collapse a listing to per-domain counts — the cheap first call of a triage
 * run, which tells an agent what the backlog is made of for a few hundred bytes
 * instead of a few hundred kilobytes, and what to then pass as `query`.
 */
export function groupTabsByDomain(tabs: BridgeTab[], limit: number): TabsListGroupResult {
  const byDomain = new Map<string, TabDomainGroup>();
  for (const tab of tabs) {
    const domain = tabDomain(tab.url);
    let group = byDomain.get(domain);
    if (!group) {
      group = { domain, tabs: 0, discarded: 0 };
      byDomain.set(domain, group);
    }
    group.tabs += 1;
    if (tab.discarded) group.discarded += 1;
    if (tab.pinned) group.pinned = (group.pinned ?? 0) + 1;
    if (tab.clipped) group.clipped = (group.clipped ?? 0) + 1;
    if (tab.lastAccessed !== undefined && tab.lastAccessed > (group.newest ?? -1)) {
      group.newest = tab.lastAccessed;
    }
  }
  const groups = [...byDomain.values()].sort(
    (a, b) => b.tabs - a.tabs || a.domain.localeCompare(b.domain),
  );
  const result: TabsListGroupResult = {
    groups: groups.slice(0, limit),
    domains: groups.length,
    matched: tabs.length,
  };
  if (groups.length > result.groups.length) result.truncated = true;
  return result;
}

/**
 * Ceiling on one `tabs_load` batch. Loading is the one bridge method whose cost
 * is network- and memory-bound rather than IPC-bound: every tab in the batch
 * fetches a page and holds a live document afterwards. A backlog large enough to
 * need this is also large enough that the user runs an auto-discarder, so an
 * agent that asks for 200 at once is asked to chunk instead.
 */
export const TABS_LOAD_MAX_BATCH = 20;

/**
 * Wall-clock budget for one `tabs_load` call, deliberately under
 * BRIDGE_REQUEST_TIMEOUT_MS. A batch that overran the request timeout would be
 * reported to the agent as a plain timeout even though most of its tabs had in
 * fact loaded — the worst outcome available, since the agent would then repeat
 * work the browser already did. Stopping first lets the call answer for every
 * tab, marking the ones it did not reach as pending.
 */
export const TABS_LOAD_DEADLINE_MS = 30_000;

export interface TabsLoadParams {
  tabIds: number[];
}

/**
 * - `ready`: loaded and readable now.
 * - `pending`: still loading, or not reached inside the call's budget. Nothing
 *   went wrong; call again or just try `tab_read`.
 * - `failed`: will not become readable by retrying (gone, or not http(s)).
 */
export type TabLoadStatus = "ready" | "pending" | "failed";

export interface TabLoadOutcome {
  tabId: number;
  status: TabLoadStatus;
  /** The tab's URL as known before the load; absent when the tab is gone. */
  url?: string;
  /** Why it is not ready. Absent exactly when the status is "ready". */
  reason?: string;
}

export interface TabsLoadResult {
  tabs: TabLoadOutcome[];
  ready: number;
  pending: number;
  failed: number;
}

export interface TabReadParams {
  tabId: number;
}

/**
 * Said of a read whose page carried too little to be a clip. A label, not a
 * refusal — `tab_read` files and closes nothing, so it hands the agent the text
 * along with the reason to distrust it. `tab_clip`, which would file and close,
 * refuses the same page with the `thin-content` error instead.
 */
export interface ThinReadNote {
  /** Characters of visible text, by the extension's own count. */
  chars: number;
  /** A known bot-check signature matched as well. */
  challengeSuspect: boolean;
}

export interface TabReadResult {
  tabId: number;
  title: string;
  url: string;
  author: string;
  published: string;
  description: string;
  site: string;
  wordCount: number;
  markdown: string;
  /** Only when the page was too thin to clip. Additive: absent is the norm. */
  thin?: ThinReadNote;
  /**
   * Present when the tab shows a paper's PDF, which the extension cannot read:
   * the paper's abstract page, at this address, is what was read instead. The
   * title, author and date are the paper's, and `markdown` holds its abstract,
   * not its text (#95).
   */
  abstractPage?: string;
}

export interface TabClipParams {
  tabId: number;
  /** Close the tab once the note has been filed. Default false. */
  close?: boolean;
  /**
   * File into this vault instead of the configured one, for this call only.
   * Nothing is persisted — the next clip goes back to settings. Naming a vault
   * also names Obsidian as the destination, for a user whose setting is `file`,
   * and it outranks Zotero routing for the same reason: a destination the
   * caller asked for outright is not a destination to be routed away from.
   */
  vault?: string;
  /**
   * File this paper into this Zotero collection, a name or a path such as
   * `Vision/Diffusion`, for this call only. It must name one collection that
   * exists; none is created. Naming one means "this paper goes to Zotero", so
   * the call is refused, never quietly filed elsewhere, whenever that cannot
   * happen: with `vault`, with routing off, or on a tab with no citation data.
   */
  collection?: string;
}

/**
 * Where a clip is filed. Never inferred: the extension cannot tell a refused
 * `obsidian://` handoff from a successful one, so "we noticed it failed, saving
 * a file instead" would be a guess. The user picks it in settings, and
 * `tab_clip`'s `vault` override names Obsidian for one call.
 *
 * Declared here rather than in `storage.ts` because it now crosses the wire:
 * both halves of a clip's report — which destination filed it, and who is in a
 * position to confirm it — are the same distinction.
 *
 * Zotero is deliberately not a member. This is the *setting*, and the setting is
 * a choice between the two note destinations; Zotero is a per-tab routing
 * outcome that overrides whichever of them is configured (see
 * `ZoteroClipResult`). Widening this type would put "Zotero" where the options
 * page offers no such radio.
 */
export type ClipDestination = "obsidian" | "file";

/**
 * Who established that a clip is on disk. Nothing is closed over a clip nobody
 * could confirm, so this says whose word the close rests on.
 *
 * - `browser` — the extension watched the filing happen, which is the one thing
 *   it can never do for Obsidian. Two destinations can say it: a file whose
 *   download was **seen** to reach `state: "complete"`, and a Zotero item read
 *   back from the library through the local API after it was written, under
 *   the title that was sent (and, with a PDF, carrying the checksum of the
 *   bytes that were sent).
 * - `gullet` — the Obsidian destination, verified against the vault on disk by
 *   the sidecar (see gullet/src/clip-verify.ts). The extension never reports
 *   this: an `obsidian://` handoff is unobservable from inside the browser.
 * - `nobody` — no one could check. For Obsidian that is the ordinary case of an
 *   unreadable or unknown vault. For a file it means the browser had already
 *   erased the download's record, which is equally consistent with an
 *   interrupted write, so nothing was observed.
 *
 * `nobody` is fail-open, never a failure — the clip may well have landed. What
 * it is not is grounds for closing a tab whose destination could have proved
 * itself and did not: `clipAndVerify` closes an unconfirmed *Obsidian* clip
 * (the pre-verification behaviour, and the handoff was never observable) and
 * keeps an unconfirmed *file* clip's tab open.
 */
export type ClipConfirmedBy = "browser" | "gullet" | "nobody";

interface TabClipFiling {
  tabId: number;
  title: string;
  url: string;
  /**
   * Where the note went. Vault-relative and extension-less for Obsidian (which
   * appends `.md`); the absolute path the browser reported writing, for a file.
   * A file clip can lack it (see `FileClipResult`) and a Zotero clip never has
   * one — no note is written; the item lives in the library.
   */
  file?: string;
  /**
   * Whose proof the clip rests on. Gullet upgrades `nobody` to `gullet` when it
   * finds the note, so the value an agent sees may be stronger than the one the
   * extension sent.
   */
  confirmedBy: ClipConfirmedBy;
  closed: boolean;
  /** Present when `close` was honoured — pass to `undo_close` to reopen. */
  batchId?: string;
}

export interface ObsidianClipResult extends TabClipFiling {
  destination: "obsidian";
  /** The note path handed to Obsidian. Always known: we composed it. */
  file: string;
  /**
   * Vault the note was handed to. Always reported, so a clip that used an
   * override says so rather than leaving the agent to assume it worked.
   */
  vault: string;
  /**
   * SHA-256, hex, of the exact note text handed to Obsidian.
   *
   * The one thing that identifies *this* invocation on disk. Freshness and the
   * note's own `source` cannot separate two clips of the same page racing from
   * two agent sessions, so a sidecar that can hash the file can attribute the
   * note to the request that wrote it — see gullet/src/clip-verify.ts.
   *
   * Optional because an older extension does not send it and the sidecar must
   * keep working against one. Identical in both clip modes: clipboard and
   * legacy-uri carry the same text by different roads. Absent from a file clip,
   * which nothing has to attribute — the browser already watched it land.
   */
  contentHash?: string;
}

export interface FileClipResult extends TabClipFiling {
  destination: "file";
  /**
   * Absolute path the browser reported writing.
   *
   * Absent exactly when `confirmedBy` is `nobody`: the download's record was
   * already gone, which is both why nothing could be confirmed and why there is
   * no path to report. Substituting the path we *asked* for would hand an agent
   * a download-folder-relative string it cannot tell from a real one — and this
   * is the case where it would most likely be wrong, since
   * `conflictAction: "uniquify"` may have renamed the file.
   */
  file?: string;
}

/**
 * A tab filed into Zotero, because the user routes papers there and this tab
 * carries citation data (`zoteroDestination` in background.ts — the same
 * routing the popup's Devour runs, so the two surfaces cannot disagree about a
 * verdict; they differ only in that the bridge may not wake a tab to obtain
 * one).
 *
 * It carries no `file` and no `vault`: nothing here writes a note. `confirmedBy`
 * is `"browser"` and cannot be anything else — the item was read back from the
 * library, which is what licenses the close, or the call failed with
 * `zotero-failed` and no result at all. There is consequently nothing for
 * Gullet to verify, and it does not try.
 */
export interface ZoteroClipResult extends TabClipFiling {
  destination: "zotero";
  confirmedBy: "browser";
  /**
   * Whether the PDF the page names is attached: `none` when the page names
   * none, `failed` when it could not be fetched or attached (`pdfNote` says
   * why). The item is in the library either way. Optional because an older
   * extension does not send it.
   */
  pdf?: "attached" | "none" | "failed";
  pdfNote?: string;
  /**
   * The collection the item was filed into, as its names from the top level
   * joined by `/`, taken from the library. Absent means the library root, or
   * an older extension.
   */
  collection?: string;
  /** The Zotero item: the one just written, or the one already there. Absent from an older extension. */
  itemKey?: string;
  /**
   * The paper was already in the library, so nothing was written: no item, no
   * PDF, no collection change. Still `confirmedBy: "browser"`, because the item
   * was read from the library, which is what licenses closing the tab. `pdf`
   * then describes the existing item, and `matchedBy` names the rule that
   * recognised it: the same DOI, the same arXiv id, the same URL, or the same
   * title and first author. An older extension files a duplicate instead.
   */
  existing?: true;
  matchedBy?: "doi" | "arxiv" | "url" | "title";
  /** Why the call's `collection` was not applied to a paper already in the library. */
  collectionNote?: string;
}

export type TabClipResult = ObsidianClipResult | FileClipResult | ZoteroClipResult;

/**
 * `zotero_attach_pdf`: exactly one way of naming an item already in the
 * library. There is deliberately no PDF address: the browser fetches the PDF
 * with the user's cookies, so the address comes from the item's own data, never
 * from the caller (§Trust boundary).
 */
export type ZoteroAttachPdfParams = { itemKey: string } | { doi: string } | { url: string };

export interface ZoteroAttachPdfResult {
  itemKey: string;
  /** The item's title, read from the library. */
  title: string;
  /** `already-attached`: the item holds a PDF file, and nothing was written. */
  pdf: "attached" | "already-attached";
  /** Where the attached PDF came from. */
  pdfUrl?: string;
  /**
   * Said with `already-attached` when Zotero holds the file but this machine
   * does not have it yet: a file synced from another computer and not
   * downloaded here.
   */
  pdfNote?: string;
}

/**
 * How long Gullet waits for one request. Every method gets
 * BRIDGE_REQUEST_TIMEOUT_MS except the two that can end in a Zotero save:
 * `tab_clip` and `zotero_attach_pdf`. Either may wait for a slot in the save
 * pool (`ZOTERO_SAVE_CONCURRENCY`) and for an earlier save of the same item,
 * read a landing page (20 s ceiling), and download a PDF (60 s ceiling), so a
 * 45 s deadline told the agent it timed out while the paper was still being
 * filed (#143).
 */
export const ZOTERO_REQUEST_TIMEOUT_MS = 180_000;

export function bridgeRequestTimeoutMs(method: BridgeWireMethod): number {
  return method === "tab_clip" || method === "zotero_attach_pdf"
    ? ZOTERO_REQUEST_TIMEOUT_MS
    : BRIDGE_REQUEST_TIMEOUT_MS;
}

export interface TabsCloseParams {
  tabIds: number[];
}

export interface ClosedTabEntry {
  url: string;
  title: string;
  pinned: boolean;
  windowId: number;
  index: number;
  /**
   * Private/incognito tab. Absent on entries written before this was recorded,
   * which are treated as normal — a restore must never move a private URL into
   * a normal window, where it would enter history and sync.
   */
  incognito?: boolean;
}

export interface TabsCloseResult {
  /** Tabs actually closed. Always equals `entries.length` — a close nothing
   * recorded would be a close `undo_close` could not reverse, so it is not made. */
  closed: number;
  /** Hand back to `undo_close` to reopen exactly this batch. */
  batchId: string;
  entries: ClosedTabEntry[];
  /**
   * Requested ids that no longer resolve, so nothing was done about them.
   * Omitted when every id resolved. Usually stale rather than already closed —
   * Chrome renumbers a tab when it discards it.
   */
  missing?: number[];
  /**
   * Requested ids whose tabs are still open: they had not committed a URL yet,
   * so closing them could not have been undone; the browser refused the
   * removal; or they are Zen stand-ins (also in `standIns`). Omitted when empty.
   */
  skipped?: number[];
  /**
   * The ids in `skipped` that are Zen's stand-in copies of a page shown in
   * another window: closing one would close that page. Omitted when empty.
   */
  standIns?: number[];
}

export interface UndoCloseParams {
  /** Omit to undo the most recent batch. */
  batchId?: string;
}

export interface UndoCloseResult {
  batchId: string;
  restored: number;
  failed: number;
}

// --- Digest ----------------------------------------------------------------
//
// An agent's reading of a sitting, reported for the user to act on. The report
// is a claim, not a command: receiving it stores it and nothing else — nothing
// is grouped or closed until the user clicks in the full view's Digest panel.
// Every string in it is web-derived text relayed by a model that read untrusted
// pages, which is why the parser below normalizes all of it and why nothing
// renders it as anything but text.

/**
 * Where the agent thinks one item should go: a route per tab, so a tab leaves
 * with a fate and a place it went (docs/ROADMAP.md §The triage model). Keep is
 * not a fate: pinned and active tabs are never offered as a decision.
 *
 * - `track` — a deadline, or in progress. Stays open, offered a Move to top,
 *   and gets a line in the tracker note (with `due` when there is one).
 * - `read` — the user will read or watch it start to finish. The user's setting
 *   says where it goes: a line in the reading note, closed once Gullet has
 *   written it, or an app the agent saves to with its own tools and names in
 *   `savedTo`; then the row closes only on that claim, which nothing here checks.
 * - `note` — might be needed again for something the user already does. One
 *   line in the running note named by `topic`, then closed once Gullet has
 *   written the line. `try` makes the line a checkbox.
 * - `close` — read, judged, and offered for one undoable close.
 * - `could-not-read` — the reading never reached the content; left open.
 */
export const DIGEST_FATES = ["track", "read", "note", "close", "could-not-read"] as const;
export type DigestFate = (typeof DIGEST_FATES)[number];

/** The fates that can get a line on disk. */
export type DigestLineFate = "note" | "track" | "read";

/** `note` in its topic note, `track` in the tracker, `read` in the reading note. */
export function fateHasLine(fate: unknown): fate is DigestLineFate {
  return fate === "note" || fate === "track" || fate === "read";
}

/** The note `read` lines go to, by name, beside the topic notes. */
export const READING_NOTE = "Reading";

/** What the `read` fate was called before 0.6.1, when Readwise was the only app. */
const READWISE = "Readwise";

/**
 * A digest item in today's words, whichever it came in: `readwise` is `read`,
 * and `readwise: "saved"` is `savedTo: "Readwise"`. Anything else is untouched,
 * so the parser still sees, and refuses, what is wrong with it.
 */
export function fromReadwiseItem(raw: unknown): unknown {
  const item = asRecord(raw);
  if (!item || !speaksReadwise(item)) return raw;
  const { readwise, ...rest } = item;
  return {
    ...rest,
    ...(item.fate === "readwise" ? { fate: "read" } : {}),
    ...(readwise === "saved" ? { savedTo: READWISE } : readwise === undefined ? {} : { readwise }),
  };
}

/**
 * The same item for a peer from before 0.6.1. Its one claim is a save to
 * Readwise, so a save to any other app is not passed on, and the row stays open.
 */
export function toReadwiseItem(raw: unknown): unknown {
  const item = asRecord(raw);
  if (!item || item.fate !== "read") return raw;
  const { savedTo, ...rest } = item;
  const saved = typeof savedTo === "string" && /^readwise( reader)?$/i.test(savedTo.trim());
  return { ...rest, fate: "readwise", ...(saved ? { readwise: "saved" } : {}) };
}

/** Whether an item is in the words used before 0.6.1. */
export function speaksReadwise(raw: unknown): boolean {
  const item = asRecord(raw);
  return item !== null && (item.fate === "readwise" || "readwise" in item);
}

/** Why a `could-not-read` item could not be read. Required for that fate, refused for the others. */
export const DIGEST_UNREADABLE = [
  "thin",
  "login-wall",
  "bot-check",
  "no-transcript",
  "pdf-viewer",
  "discarded",
  "other",
] as const;
export type DigestUnreadable = (typeof DIGEST_UNREADABLE)[number];

export interface DigestReportItem {
  /**
   * The tab the agent read, from `tabs_list`. Identity is this id **and** the
   * URL together: an item acts on a tab only when both still agree, or when the
   * URL alone names exactly one tab in the same window (see `src/digest.ts`).
   */
  tabId: number;
  /** The tab's page, http(s) — what `tabs_list` showed. */
  url: string;
  title: string;
  fate: DigestFate;
  /** One line. */
  reason: string;
  /** One line quoted from the page. */
  quote?: string;
  /** Which of the user's interests it matched. */
  interest?: string;
  /** http(s): a link post's outbound target (reddit), when it differs from `url`. */
  link?: string;
  unreadable?: DigestUnreadable;
  /**
   * A bare note name: the topic note a `note` line goes to (required there),
   * and on any fate the key a row is grouped by. See `digestTopicProblem`.
   */
  topic?: string;
  /** `note` only: the line is a checkbox, "to try". */
  try?: true;
  /** `track` only: an ISO date, `YYYY-MM-DD`. */
  due?: string;
  /** `read` only: the app the agent says it saved the page to. Its claim; never checked. */
  savedTo?: string;
}

/** Why an item's line was not written. A closed set: it is stored and shown. */
export const DIGEST_ROUTE_FAILURES = [
  /** `routes.enabled` is false in Gullet's config. */
  "off",
  /** No vault to write into, or Obsidian's registry does not know it. */
  "no-vault",
  /** The configured folder or the topic would lead outside the vault. */
  "outside-folder",
  /** The file system refused the write. */
  "write-error",
  /** The line is on disk and no longer reads as Tabglutton wrote it, so it is the user's now. */
  "edited",
  /** The topic names the tracker note, where only track lines go. */
  "tracker-topic",
  // A page that goes to an app Gullet saves to (`SAVE_SERVICES`), not to a note.
  /** Gullet holds no key for the app. */
  "not-connected",
  /** The app no longer accepts the key. */
  "key-rejected",
  /** The app's rate limit, or more pages than one press has time for. Pressing again goes on. */
  "app-busy",
  /** No answer from the app. The page may or may not be there; saving it again is safe. */
  "app-unreachable",
  /** The app answered and did not confirm the save. */
  "app-refused",
  // The rest are the extension's own: the request never got an answer.
  /** The agent bridge is switched off. */
  "bridge-off",
  /** No Gullet is connected. */
  "offline",
  /** The connected Gullet cannot write on approval. */
  "outdated",
  /** Gullet was asked and did not answer. The line may or may not be on disk. */
  "no-answer",
] as const;
export type DigestRouteFailure = (typeof DIGEST_ROUTE_FAILURES)[number];

/**
 * What became of an item's line. `file` is vault-relative when the routes
 * folder is in the vault, else the absolute path. `created`: Gullet made the
 * note for this line — a new topic. Absent on an item: never attempted.
 */
export type DigestRoute =
  | {
      state: "written";
      file: string;
      created?: true;
      at: number;
      /**
       * The line as it was written. Absent on one written before 0.6.0, which
       * is the agent's own line for the agent's fate.
       */
      wrote?: DigestLineItem;
      /** Why the latest attempt to change or remove it did not. */
      problem?: DigestRouteFailure;
    }
  /** The app confirmed it has the page. `noted`: the row's line is on it too. */
  | { state: "saved"; service: SaveServiceId; noted: boolean; at: number }
  | { state: "failed"; reason: DigestRouteFailure; at: number };

/** One line's outcome, as Gullet reports it over `digest_mirror`. */
export type DigestLineOutcome =
  | { index: number; state: "written"; file: string; created?: true }
  | { index: number; state: "failed"; reason: DigestRouteFailure };

/** What a line is made of: the fields `routeLine` prints, and the fate that picks its note. */
export interface DigestLineItem {
  fate: DigestLineFate;
  url: string;
  title: string;
  reason: string;
  /** `note` only, and required there: the note the line goes to. */
  topic?: string;
  try?: true;
  due?: string;
}

/**
 * One line to change. `want` is the line as approved, or null to take it out.
 * `was` is every form it may have on disk: a line that reads otherwise was
 * edited by the user, and is never touched.
 */
export interface DigestLineChange {
  index: number;
  want: DigestLineItem | null;
  was: DigestLineItem[];
}

/**
 * Where Gullet's folders are when its config names no absolute one: `vault`,
 * the user's Obsidian vault, when clips go to Obsidian and one is set; `files`,
 * when clips go to Markdown files, for the notes folder Gullet keeps for that.
 * Neither: an Obsidian destination with no vault yet, and nothing is written.
 * The browser never names a path.
 */
export interface NotesPlace {
  vault?: string;
  files?: true;
}

/** Extension → hub, once the user has approved: see `BRIDGE_HUB_METHODS`. */
export interface DigestLinesParams extends NotesPlace {
  digestId: string;
  /** Save `read` items to this app instead of writing them in the reading note. */
  reading?: SaveServiceId;
  lines: DigestLineChange[];
}

/** `removed`: no line of ours for this item is on disk any more. `saved`: see `DigestRoute`. */
export type DigestLineResult =
  | DigestLineOutcome
  | { index: number; state: "saved"; service: SaveServiceId; noted: boolean }
  | { index: number; state: "removed" };

/**
 * Extension → hub, from Settings: connect an app with the user's key, forget
 * the key (`null`), or, with no `key`, ask whether the stored one works. Gullet
 * keeps the key; the browser never does and is never told it.
 */
export interface SaveServiceParams {
  service: SaveServiceId;
  key?: string | null;
}

export type SaveServiceResult =
  | { connected: true }
  /** Whatever was stored before stands, except after `key: null`. */
  | { connected: false; reason: DigestRouteFailure };

/** Longer than any token an app hands out. */
const SAVE_KEY_MAX = 512;

export function parseSaveServiceParams(raw: unknown): SaveServiceParams {
  const obj = asRecord(raw);
  if (!isSaveServiceId(obj?.service)) badRequest("service is not one this Gullet saves to");
  const { service, key } = obj;
  if (key === undefined || key === null) return { service, ...(key === null ? { key } : {}) };
  // One printable word: it goes into a header.
  if (typeof key !== "string" || key.length > SAVE_KEY_MAX || !/^[\x21-\x7e]+$/.test(key)) {
    badRequest("key must be one word of printable text");
  }
  return { service, key };
}

export function parseSaveServiceResult(raw: unknown): SaveServiceResult {
  const obj = asRecord(raw);
  if (obj?.connected === true) return { connected: true };
  const reason = DIGEST_ROUTE_FAILURES.find((r) => r === obj?.reason);
  return { connected: false, reason: reason ?? "no-answer" };
}

/**
 * Who wrote the report, as Gullet heard it from the MCP client's own
 * `initialize`. Gullet overwrites anything a model sends here, so this is the
 * harness naming itself — still self-reported, and labelled so wherever shown.
 */
export interface DigestReporter {
  client?: string;
  clientVersion?: string;
  gullet?: string;
}

export interface DigestReportParams {
  /** `sources` are the sitting's feed hostnames. */
  sitting?: { label?: string; sources?: string[] };
  items: DigestReportItem[];
  reporter?: DigestReporter;
}

/**
 * Whether the digest's markdown note reached the disk. Gullet writes it (the
 * browser cannot see a vault) and reports back through `digest_mirror`, so a
 * fresh digest is `pending` until it does. A re-sent identical report retries
 * only `pending` or `failed`.
 */
export type DigestMirrorState =
  | { state: "pending" }
  | { state: "written"; file: string; at: number }
  | { state: "failed"; reason: string; at: number }
  | { state: "off"; at: number };

/** One item as the note is written from it: the agent's claims only. */
export type DigestNoteItem = Omit<DigestReportItem, "tabId">;

/**
 * The stored digest, as Gullet needs it to write the note. Generated from the
 * structured record the extension kept, never from anything the agent wrote as
 * markdown. `firstAccessed`/`lastAccessed` are browser facts (the matched tabs'
 * `lastAccessed`), kept apart from the agent's claims.
 */
export interface DigestNoteSource {
  id: string;
  receivedAt: number;
  reporter: DigestReporter;
  sitting: { label?: string; sources: string[]; firstAccessed?: number; lastAccessed?: number };
  items: DigestNoteItem[];
}

export interface DigestReportResult extends NotesPlace {
  digestId: string;
  /** `duplicate`: an identical report is already held, and nothing was stored twice. */
  stored: "new" | "duplicate";
  /** By fate. */
  counts: Record<string, number>;
  /**
   * Item indices whose `tabId` was not open on that `url` when the report
   * arrived. Stored anyway — the panel says so on the row, and an action later
   * refuses rather than guesses.
   */
  unmatched?: number[];
  mirror: DigestMirrorState;
  /**
   * Always empty since 0.6.0: lines wait for the user's approval and are asked
   * for with `digest_lines`. An older extension lists the `note` and `track`
   * items to write at once, which Gullet still does for it; an older Gullet
   * reads the empty list and writes nothing unreviewed. Gullet strips it.
   */
  routesDue: number[];
  /** Gullet strips it, and the `NotesPlace` fields, before the agent sees the result. */
  note: DigestNoteSource;
  /** One sentence for the agent to relay. */
  next: string;
}

/** How many items the agent gave each fate. */
export function digestCounts(
  items: ReadonlyArray<{ fate: DigestFate }>,
): Record<DigestFate, number> {
  const counts = { track: 0, read: 0, note: 0, close: 0, "could-not-read": 0 };
  for (const item of items) counts[item.fate] += 1;
  return counts;
}

/** What `digest_report` tells the agent to tell the user. */
export const DIGEST_REPORT_NEXT =
  "The digest is in Tabglutton's full view, under Digest (the popup offers Review digest). Nothing was moved, closed or written to a topic, tracker or reading note: the user edits and approves the lines there.";

/**
 * Gullet → extension: what became of the note (`state`, see
 * `DigestMirrorState`) and of each line (`lines`, see `DigestRoute`). Either
 * may be absent when Gullet did not attempt it this time, but not both.
 */
export interface DigestMirrorParams {
  digestId: string;
  state?: "written" | "failed" | "off";
  file?: string;
  reason?: string;
  lines?: DigestLineOutcome[];
}

// --- Parsing ---------------------------------------------------------------

/** Plain-object guard. Shared: both ends narrow untrusted JSON this way. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Every `type` this protocol carries — kept beside the unions it mirrors. */
const MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "challenge",
  "hello",
  "hello-ack",
  "hello-error",
  "request",
  "response",
  "sessions",
  "ping",
  "pong",
]);

/** Parse a frame into a typed message, or null if it is not one we understand. */
export function parseMessage(raw: string): BridgeMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const obj = asRecord(parsed);
  if (!obj || typeof obj.type !== "string") return null;
  return MESSAGE_TYPES.has(obj.type) ? (obj as unknown as BridgeMessage) : null;
}

/** Narrow untrusted `params` for a method, throwing a BridgeError-shaped reason. */
export class BridgeRequestError extends Error {
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.name = "BridgeRequestError";
    this.code = code;
  }

  toBridgeError(): BridgeError {
    return { code: this.code, message: this.message };
  }
}

/** Message of an arbitrary throw. Both ends surface these to a model verbatim. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Any throw as a wire error. What an *unexpected* error becomes is part of the
 * shared contract, so it is decided here rather than once per runtime.
 */
export function toBridgeError(err: unknown): BridgeError {
  return err instanceof BridgeRequestError
    ? err.toBridgeError()
    : { code: "internal", message: errorMessage(err) };
}

function badRequest(message: string): never {
  throw new BridgeRequestError("bad-request", message);
}

export function parseTabsListParams(raw: unknown): ResolvedTabsListParams {
  const obj = asRecord(raw) ?? {};
  const scope = obj.scope;
  if (scope !== undefined && scope !== "all" && scope !== "current-window") {
    badRequest(`scope must be "all" or "current-window"`);
  }
  const includeHidden = obj.includeHidden;
  if (includeHidden !== undefined && typeof includeHidden !== "boolean") {
    badRequest("includeHidden must be a boolean");
  }
  const query = obj.query;
  if (query !== undefined && typeof query !== "string") badRequest("query must be a string");
  const sort = obj.sort;
  if (sort !== undefined && sort !== "recent" && sort !== "oldest" && sort !== "window") {
    badRequest(`sort must be "recent", "oldest", or "window"`);
  }
  const groupBy = obj.groupBy;
  if (groupBy !== undefined && groupBy !== "domain") badRequest(`groupBy must be "domain"`);
  const domain = parseDomainFilter(obj.domain);
  const limit = obj.limit;
  if (limit !== undefined) {
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
      badRequest("limit must be a positive integer");
    }
    if (limit > TABS_LIST_MAX_LIMIT) {
      badRequest(`limit must be at most ${TABS_LIST_MAX_LIMIT}; narrow with query instead`);
    }
  }
  return {
    scope: scope ?? "all",
    includeHidden: includeHidden ?? true,
    sort: sort ?? "recent",
    // The default depends on what is being counted; an explicit limit governs both.
    limit:
      limit ?? (groupBy === "domain" ? TABS_LIST_DEFAULT_GROUP_LIMIT : TABS_LIST_DEFAULT_LIMIT),
    ...(query !== undefined && query.trim() !== "" ? { query: query.trim() } : {}),
    ...(domain !== undefined ? { domain } : {}),
    ...(groupBy !== undefined ? { groupBy } : {}),
  };
}

/**
 * A `domain` filter is absent or a bare host in the form `tabDomain` gives it:
 * lower-cased, without `www.`. A URL or a blank is refused rather than matched
 * against nothing, which would answer "no tabs" to a malformed question.
 */
function parseDomainFilter(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") badRequest("domain must be a string");
  const host = raw
    .trim()
    .toLowerCase()
    .replace(/^www\./, "");
  if (!/^[a-z0-9.-]+$/.test(host) || !/[a-z0-9]/.test(host)) {
    badRequest(
      `domain must be a host such as "x.com", as groupBy: "domain" names it, not ${JSON.stringify(raw)}`,
    );
  }
  return host;
}

function requireTabId(raw: unknown): number {
  const obj = asRecord(raw);
  const tabId = obj?.tabId;
  if (typeof tabId !== "number" || !Number.isInteger(tabId)) {
    badRequest("tabId must be an integer");
  }
  return tabId;
}

export function parseTabReadParams(raw: unknown): TabReadParams {
  return { tabId: requireTabId(raw) };
}

export function parseTabClipParams(raw: unknown): TabClipParams {
  const obj = asRecord(raw) ?? {};
  if (obj.close !== undefined && typeof obj.close !== "boolean") {
    badRequest("close must be a boolean");
  }
  // Ahead of vault and collection, as before they existed, so a call wrong in
  // several ways still reports the same error first.
  const tabId = requireTabId(raw);
  const vault = parseVaultOverride(obj.vault);
  const collection = parseCollectionOverride(obj.collection);
  if (vault.vault !== undefined && collection.collection !== undefined) {
    badRequest(
      "collection files a paper into Zotero and vault files a note into Obsidian; pass one or the other",
    );
  }
  return { tabId, close: obj.close ?? false, ...vault, ...collection };
}

export function parseZoteroAttachPdfParams(raw: unknown): ZoteroAttachPdfParams {
  const obj = asRecord(raw) ?? {};
  // `null` is absent: some clients serialize an omitted optional that way.
  const named = (["itemKey", "doi", "url"] as const).filter(
    (field) => obj[field] !== undefined && obj[field] !== null,
  );
  if (named.length !== 1) badRequest("name the item with exactly one of itemKey, doi, or url");
  const field = named[0] ?? "itemKey";
  const value = obj[field];
  if (typeof value !== "string" || !value.trim()) badRequest(`${field} must be a non-empty string`);
  const trimmed = value.trim();
  if (field === "url" && !/^https?:\/\//i.test(trimmed))
    badRequest("url must be an http(s) address");
  if (field === "itemKey") return { itemKey: trimmed };
  if (field === "url") return { url: trimmed };
  return { doi: trimmed };
}

/**
 * A collection override is absent or a non-blank name or path. A blank one is
 * refused rather than read as "the setting's collection", for the reason a
 * blank vault is: the agent asked for a specific place.
 */
export function parseCollectionOverride(raw: unknown): { collection?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== "string") badRequest("collection must be a string");
  const collection = raw.trim();
  if (!collection) {
    badRequest("collection must not be empty — omit it to use the configured collection");
  }
  return { collection };
}

/**
 * A vault override is absent or a usable name — never an empty string.
 *
 * `""` would otherwise reach `obsidianClipRequest`, which appends `&vault=` only
 * for a truthy value, so a blank override would silently mean "whichever vault
 * Obsidian has open" instead of the configured one. Falling back to settings on
 * a blank is the wrong repair too: the agent asked for a specific destination
 * and would be told it got one. Refusing is the only answer that cannot mislead.
 *
 * Exported so Gullet can vet an override on its own — against Obsidian's local
 * registry, which only the sidecar can read — without adopting the rest of
 * `tab_clip`'s contract, which stays the extension's to enforce.
 */
export function parseVaultOverride(raw: unknown): { vault?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== "string") badRequest("vault must be a string");
  const vault = raw.trim();
  if (!vault) badRequest("vault must not be empty — omit it to use the configured vault");
  const warning = vaultWarningFor(vault);
  if (warning) badRequest(warning);
  return { vault };
}

/**
 * Deduplicated tab ids. Deduplicating rather than rejecting matters most for
 * `tabs_close`, where a repeated id would be looked up twice — recording the
 * same tab twice, inflating the `closed` count, and reopening two copies of it
 * on undo — and Chrome rejects the whole `tabs.remove` call on the second one.
 */
function requireTabIds(raw: unknown): number[] {
  const obj = asRecord(raw) ?? {};
  const ids = obj.tabIds;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "number" || !Number.isInteger(id))) {
    badRequest("tabIds must be an array of integers");
  }
  if (ids.length === 0) badRequest("tabIds must not be empty");
  return [...new Set(ids as number[])];
}

export function parseTabsCloseParams(raw: unknown): TabsCloseParams {
  return { tabIds: requireTabIds(raw) };
}

export function parseTabsLoadParams(raw: unknown): TabsLoadParams {
  const tabIds = requireTabIds(raw);
  // After dedup, so a caller is never told to split a batch that was only
  // oversized because it repeated itself.
  if (tabIds.length > TABS_LOAD_MAX_BATCH) {
    badRequest(
      `tabIds has ${tabIds.length} tabs; load at most ${TABS_LOAD_MAX_BATCH} at a time and call again for the rest`,
    );
  }
  return { tabIds };
}

export function parseUndoCloseParams(raw: unknown): UndoCloseParams {
  const obj = asRecord(raw) ?? {};
  const batchId = obj.batchId;
  if (batchId !== undefined && typeof batchId !== "string") {
    badRequest("batchId must be a string");
  }
  return batchId === undefined ? {} : { batchId };
}

/**
 * Every limit `digest_report` enforces. Over-long fields are **refused**, never
 * truncated: the agent re-sends, and nothing it wrote is silently cut. A
 * reason is one line for every fate, because a route's reason becomes the
 * line Gullet writes into a note.
 *
 * `items` is a ceiling on one report, not on a sitting: a sitting bigger than
 * that goes in as several reports, each one honest group (one site, one topic)
 * of at most this many.
 */
export const DIGEST_LIMITS = {
  items: 150,
  /** UTF-8 bytes of the whole params object as JSON. */
  paramsBytes: 200_000,
  url: 2048,
  title: 300,
  reason: 240,
  quote: 300,
  interest: 80,
  topic: 60,
  label: 80,
  app: 40,
  sources: 8,
  reporterField: 60,
} as const;

// C0 and C1 controls, and the bidi embeddings, overrides, isolates and marks
// (U+202A-202E, U+2066-2069, U+200E/F). Stripping bidi stops a title from
// visually reordering the host printed beside it.
// oxlint-disable-next-line no-control-regex
const DIGEST_STRIP = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

/**
 * One line of inert text: trimmed, controls and bidi characters removed, and
 * every whitespace run — newlines included — collapsed to a single space.
 * Collapsing newlines is what makes heading, fence, and frontmatter injection
 * into the mirrored note structurally impossible rather than escaped. Tabs and
 * newlines become spaces before the strip, so words never fuse.
 */
export function sanitizeDigestText(value: string): string {
  return value.replace(/\s+/g, " ").replace(DIGEST_STRIP, "").replace(/ {2,}/g, " ").trim();
}

const SOURCE_HOST = /^[a-z0-9.-]{1,253}$/i;

function digestString(
  obj: Record<string, unknown>,
  key: string,
  where: string,
  max: number,
  required: boolean,
): string | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    if (required) badRequest(`${where}.${key} is required`);
    return undefined;
  }
  if (typeof raw !== "string") badRequest(`${where}.${key} must be a string`);
  const value = sanitizeDigestText(raw);
  if (value.length > max) {
    badRequest(
      `${where}.${key} is ${value.length} characters; the limit is ${max}. Shorten it and send the report again.`,
    );
  }
  return value;
}

function digestUrl(
  obj: Record<string, unknown>,
  key: string,
  where: string,
  required: boolean,
  max: number = DIGEST_LIMITS.url,
): string | undefined {
  const value = digestString(obj, key, where, max, required);
  if (value === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    badRequest(`${where}.${key} is not a URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    badRequest(`${where}.${key} must be an http or https URL`);
  }
  return value;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date written `YYYY-MM-DD`. */
function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/**
 * Why `topic` is not a bare note name, or null when it is. The name becomes a
 * file in Gullet's routes folder, so it is held to the strictest of the
 * platform rules notes are already named by (`sanitizePathSegment`'s Windows
 * branch, which a vault synced anywhere must satisfy): a name those rules would
 * change is refused, never rewritten, so the note the agent named is the note
 * that gets the line. No path separators, so it cannot leave the folder.
 */
export function digestTopicProblem(topic: string): string | null {
  if (!topic) return "must not be empty";
  if (topic.length > DIGEST_LIMITS.topic) {
    return `is ${topic.length} characters; the limit is ${DIGEST_LIMITS.topic}`;
  }
  if (sanitizeDigestText(topic) !== topic || sanitizePathSegment(topic, "win") !== topic) {
    return 'must be a bare note name: no / \\ : * ? " < > | # ^ [ ], no leading dot, no trailing dot or space';
  }
  return null;
}

function parseDigestItem(raw: unknown, index: number): DigestReportItem {
  const where = `items[${index}]`;
  const obj = asRecord(fromReadwiseItem(raw));
  if (!obj) badRequest(`${where} must be an object`);
  const tabId = obj.tabId;
  if (typeof tabId !== "number" || !Number.isInteger(tabId)) {
    badRequest(`${where}.tabId must be an integer`);
  }
  const fate = obj.fate;
  if (typeof fate !== "string" || !(DIGEST_FATES as readonly string[]).includes(fate)) {
    badRequest(`${where}.fate must be one of ${DIGEST_FATES.join(", ")}`);
  }
  const itemFate = fate as DigestFate;
  const unreadable = obj.unreadable;
  if (itemFate === "could-not-read") {
    if (
      typeof unreadable !== "string" ||
      !(DIGEST_UNREADABLE as readonly string[]).includes(unreadable)
    ) {
      badRequest(
        `${where}.unreadable is required for could-not-read, one of ${DIGEST_UNREADABLE.join(", ")}`,
      );
    }
  } else if (unreadable !== undefined) {
    badRequest(`${where}.unreadable is only for fate could-not-read`);
  }
  const reason = digestString(obj, "reason", where, DIGEST_LIMITS.reason, true) as string;
  if (!reason) badRequest(`${where}.reason must not be empty`);
  const quote = digestString(obj, "quote", where, DIGEST_LIMITS.quote, false);
  const interest = digestString(obj, "interest", where, DIGEST_LIMITS.interest, false);
  const link = digestUrl(obj, "link", where, false);

  // Checked raw, before any normalization: a topic is a file name, and one
  // that needed rewriting is not the name the agent meant.
  const topic = obj.topic;
  if (topic !== undefined) {
    if (typeof topic !== "string") badRequest(`${where}.topic must be a string`);
    const problem = digestTopicProblem(topic);
    if (problem) badRequest(`${where}.topic ${problem}`);
  } else if (itemFate === "note") {
    badRequest(`${where}.topic is required for note: the name of the note the line goes to`);
  }
  const tryIt = obj.try;
  if (tryIt !== undefined) {
    if (typeof tryIt !== "boolean") badRequest(`${where}.try must be true or false`);
    if (tryIt && itemFate !== "note") badRequest(`${where}.try is only for fate note`);
  }
  const due = obj.due;
  if (due !== undefined) {
    if (itemFate !== "track") badRequest(`${where}.due is only for fate track`);
    if (typeof due !== "string" || !isIsoDate(due)) {
      badRequest(`${where}.due must be a date written YYYY-MM-DD`);
    }
  }
  if (obj.readwise !== undefined) {
    badRequest(`${where}.readwise is now savedTo: the app you saved the page to, by name`);
  }
  const savedTo = digestString(obj, "savedTo", where, DIGEST_LIMITS.app, false);
  if (savedTo !== undefined) {
    if (itemFate !== "read") badRequest(`${where}.savedTo is only for fate read`);
    if (!savedTo) {
      badRequest(`${where}.savedTo must name the app, and only once you have saved the page there`);
    }
  }
  return {
    tabId,
    url: digestUrl(obj, "url", where, true) as string,
    title: digestString(obj, "title", where, DIGEST_LIMITS.title, true) as string,
    fate: itemFate,
    reason,
    ...(quote ? { quote } : {}),
    ...(interest ? { interest } : {}),
    ...(link ? { link } : {}),
    ...(itemFate === "could-not-read" ? { unreadable: unreadable as DigestUnreadable } : {}),
    ...(typeof topic === "string" ? { topic } : {}),
    ...(tryIt === true ? { try: true as const } : {}),
    ...(typeof due === "string" ? { due } : {}),
    ...(savedTo ? { savedTo } : {}),
  };
}

/**
 * Narrow and normalize a `digest_report`, refusing with `bad-request` naming
 * the item index and field. Pure, shared, and the only gate: the extension
 * stores exactly what this returns.
 *
 * Two items may name the same page — a user can hold two tabs on one URL —
 * but not the same tab. A repeated `tabId` is the one duplicate refused, since
 * an item is accounted for exactly once and a tab is acted on at most once.
 *
 * `reporter` passes through, truncated rather than refused, because Gullet
 * writes it, not the model; Gullet overwrites whatever arrived there.
 */
export function parseDigestReportParams(raw: unknown): DigestReportParams {
  const obj = asRecord(raw);
  if (!obj) badRequest("params must be an object");
  const bytes = new TextEncoder().encode(JSON.stringify(obj)).length;
  if (bytes > DIGEST_LIMITS.paramsBytes) {
    badRequest(
      `The report is ${bytes} bytes; the limit is ${DIGEST_LIMITS.paramsBytes}. Shorten the reasons, or send the sitting as several reports, each one honest group (one site, one topic).`,
    );
  }
  const rawItems = obj.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    badRequest("items must be a non-empty array");
  }
  if (rawItems.length > DIGEST_LIMITS.items) {
    badRequest(
      `items has ${rawItems.length} entries; the limit is ${DIGEST_LIMITS.items}. A report is one sitting, or one honest group of it (one site, one topic) of at most ${DIGEST_LIMITS.items}: send a bigger sitting as several such reports.`,
    );
  }
  const items = rawItems.map(parseDigestItem);
  const seen = new Map<number, number>();
  items.forEach((item, index) => {
    const first = seen.get(item.tabId);
    if (first !== undefined) {
      badRequest(
        `items[${index}].tabId repeats items[${first}].tabId (${item.tabId}); account for each tab exactly once`,
      );
    }
    seen.set(item.tabId, index);
  });

  const params: DigestReportParams = { items };
  if (obj.sitting !== undefined) {
    const sitting = asRecord(obj.sitting);
    if (!sitting) badRequest("sitting must be an object");
    const label = digestString(sitting, "label", "sitting", DIGEST_LIMITS.label, false);
    let sources: string[] | undefined;
    if (sitting.sources !== undefined) {
      const list = sitting.sources;
      if (!Array.isArray(list) || list.some((s) => typeof s !== "string")) {
        badRequest("sitting.sources must be an array of hostnames");
      }
      if (list.length > DIGEST_LIMITS.sources) {
        badRequest(
          `sitting.sources has ${list.length} entries; the limit is ${DIGEST_LIMITS.sources}`,
        );
      }
      sources = (list as string[]).map((s, i) => {
        const host = s.trim().toLowerCase();
        if (!SOURCE_HOST.test(host)) badRequest(`sitting.sources[${i}] must be a bare hostname`);
        return host;
      });
    }
    params.sitting = {
      ...(label ? { label } : {}),
      ...(sources && sources.length > 0 ? { sources } : {}),
    };
  }
  const reporter = asRecord(obj.reporter);
  if (reporter) {
    const field = (key: keyof DigestReporter): string | undefined => {
      const value = reporter[key];
      if (typeof value !== "string") return undefined;
      const clean = sanitizeDigestText(value).slice(0, DIGEST_LIMITS.reporterField);
      return clean || undefined;
    };
    const client = field("client");
    const clientVersion = field("clientVersion");
    const gullet = field("gullet");
    params.reporter = {
      ...(client ? { client } : {}),
      ...(clientVersion ? { clientVersion } : {}),
      ...(gullet ? { gullet } : {}),
    };
  }
  return params;
}

/** Room for a tab's own URL, which replaces a clipped one and is not held to the report's limit. */
const LINE_URL_MAX = 32_768;

function parseLineItem(raw: unknown, where: string): DigestLineItem {
  const obj = asRecord(raw);
  if (!obj) badRequest(`${where} must be an object`);
  const fate = obj.fate;
  if (!fateHasLine(fate)) badRequest(`${where}.fate must be note, track or read`);
  const url = digestUrl(obj, "url", where, true, LINE_URL_MAX) as string;
  const title = digestString(obj, "title", where, DIGEST_LIMITS.title, true) as string;
  const reason = digestString(obj, "reason", where, DIGEST_LIMITS.reason, true) as string;
  const { topic, due } = obj;
  if (fate === "note") {
    const problem = typeof topic === "string" ? digestTopicProblem(topic) : "must be a string";
    if (problem) badRequest(`${where}.topic ${problem}`);
  }
  if (due !== undefined && (typeof due !== "string" || !isIsoDate(due))) {
    badRequest(`${where}.due must be a date written YYYY-MM-DD`);
  }
  return {
    fate,
    url,
    title,
    reason,
    ...(fate === "note" ? { topic: topic as string } : {}),
    ...(fate === "note" && obj.try === true ? { try: true as const } : {}),
    ...(fate === "track" && due !== undefined ? { due } : {}),
  };
}

/** Narrow a `digest_lines` request. Gullet's gate, as `parseDigestReportParams` is the extension's. */
export function parseDigestLinesParams(raw: unknown): DigestLinesParams {
  const obj = asRecord(raw);
  if (!obj) badRequest("params must be an object");
  const { digestId, vault, files, reading, lines } = obj;
  if (typeof digestId !== "string" || !/^[0-9a-f]{32}$/.test(digestId)) {
    badRequest("digestId must be a digest id");
  }
  if (vault !== undefined && typeof vault !== "string") badRequest("vault must be a string");
  if (reading !== undefined && !isSaveServiceId(reading)) {
    badRequest("reading is not an app this Gullet saves to");
  }
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > DIGEST_LIMITS.items) {
    badRequest(`lines must hold 1 to ${DIGEST_LIMITS.items} entries`);
  }
  const seen = new Set<number>();
  return {
    digestId,
    ...(vault ? { vault } : files === true ? { files: true as const } : {}),
    ...(reading ? { reading } : {}),
    lines: lines.map((entry, i): DigestLineChange => {
      const where = `lines[${i}]`;
      const line = asRecord(entry);
      if (!line) badRequest(`${where} must be an object`);
      const { index, was } = line;
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || seen.has(index)) {
        badRequest(`${where}.index must be an item index, named once`);
      }
      seen.add(index);
      if (!Array.isArray(was)) badRequest(`${where}.was must be an array`);
      return {
        index,
        want: line.want === null ? null : parseLineItem(line.want, `${where}.want`),
        was: was.map((w, n) => parseLineItem(w, `${where}.was[${n}]`)),
      };
    }),
  };
}

/** Narrow the hub's answer. An entry that does not parse is left out, and its line reads as unanswered. */
export function parseDigestLineResults(raw: unknown): DigestLineResult[] {
  const lines = asRecord(raw)?.lines;
  if (!Array.isArray(lines)) return [];
  return lines.flatMap((entry, i): DigestLineResult[] => {
    const obj = asRecord(entry);
    if (obj?.state === "removed" && Number.isInteger(obj.index)) {
      return [{ index: obj.index as number, state: "removed" }];
    }
    if (obj?.state === "saved" && Number.isInteger(obj.index) && isSaveServiceId(obj.service)) {
      const { index, service, noted } = obj;
      return [{ index: index as number, state: "saved", service, noted: noted === true }];
    }
    try {
      return [parseLineOutcome(entry, i)];
    } catch {
      return [];
    }
  });
}

function parseLineOutcome(raw: unknown, i: number): DigestLineOutcome {
  const where = `lines[${i}]`;
  const obj = asRecord(raw);
  if (!obj) badRequest(`${where} must be an object`);
  const index = obj.index;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
    badRequest(`${where}.index must be an item index`);
  }
  if (obj.state === "written") {
    const file = typeof obj.file === "string" ? sanitizeDigestText(obj.file).slice(0, 400) : "";
    if (!file) badRequest(`${where}.file is required when state is written`);
    return { index, state: "written", file, ...(obj.created === true ? { created: true } : {}) };
  }
  if (obj.state === "failed") {
    const reason = obj.reason;
    if (
      typeof reason !== "string" ||
      !(DIGEST_ROUTE_FAILURES as readonly string[]).includes(reason)
    ) {
      badRequest(`${where}.reason must be one of ${DIGEST_ROUTE_FAILURES.join(", ")}`);
    }
    return { index, state: "failed", reason: reason as DigestRouteFailure };
  }
  badRequest(`${where}.state must be "written" or "failed"`);
}

export function parseDigestMirrorParams(raw: unknown): DigestMirrorParams {
  const obj = asRecord(raw) ?? {};
  const digestId = obj.digestId;
  if (typeof digestId !== "string" || !/^[0-9a-f]{32}$/.test(digestId)) {
    badRequest("digestId must be a digest id");
  }
  const state = obj.state;
  if (state !== undefined && state !== "written" && state !== "failed" && state !== "off") {
    badRequest(`state must be "written", "failed", or "off"`);
  }
  let lines: DigestLineOutcome[] | undefined;
  if (obj.lines !== undefined) {
    if (!Array.isArray(obj.lines) || obj.lines.length > DIGEST_LIMITS.items) {
      badRequest(`lines must be an array of at most ${DIGEST_LIMITS.items} outcomes`);
    }
    lines = obj.lines.map(parseLineOutcome);
  }
  if (state === undefined && lines === undefined) badRequest("state or lines is required");
  const text = (key: "file" | "reason"): string | undefined => {
    const value = obj[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string") badRequest(`${key} must be a string`);
    return sanitizeDigestText(value).slice(0, 400) || undefined;
  };
  const file = text("file");
  const reason = text("reason");
  if (state === "written" && !file) badRequest("file is required when state is written");
  return {
    digestId,
    ...(state !== undefined ? { state } : {}),
    ...(file ? { file } : {}),
    ...(reason ? { reason } : {}),
    ...(lines ? { lines } : {}),
  };
}
