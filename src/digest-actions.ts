// What the Digest panel's buttons do. Every action re-resolves its items against
// a fresh listing at click time (`planDigestAction`), looks at each tab once more
// right before touching it (`recheckTarget`), and reports per item what it did.
// The destructive half goes through `src/tab-close.ts`, the one closer every
// surface shares, so every undo invariant holds with no second implementation
// (docs/ENGINEERING.md §Undo invariants). Move to top only reorders; it keeps
// the positions it moved tabs from on the digest, and its Undo puts them back.

import {
  DIGEST_FATES,
  DIGEST_LIMITS,
  digestTopicProblem,
  sanitizeDigestText,
  type DigestFate,
  type DigestLineChange,
  type DigestLineResult,
  type DigestRouteFailure,
  type SaveServiceId,
  type UndoCloseResult,
} from "./bridge-protocol.js";
import {
  buildDigestView,
  effectiveFate,
  lineToRemove,
  lineToWrite,
  planDigestAction,
  recheckTarget,
  sectionAction,
  summarizeDigest,
  wantedLine,
  withClose,
  withLineResults,
  withLinesTried,
  withMove,
  withoutLineFailure,
  type DigestAction,
  type DigestActionRecord,
  type DigestItemOutcome,
  type DigestRecord,
  type DigestSummary,
  type DigestTarget,
  type DigestUserLine,
  type DigestView,
  type LiveTab,
} from "./digest.js";
import { digestReceipt } from "./digest-receipt.js";
import { announceDigestsChanged, readDigests, toLiveTab, updateDigest } from "./digest-store.js";
import type { TabPosition } from "./move-to-top.js";
import type { NormalizeOpts } from "./normalize.js";
import type { PageFacts } from "./page-facts.js";
import { createTaskQueue } from "./serialize.js";
import type { CloseOutcome } from "./tab-close.js";
import type { UndoBatch } from "./undo-log.js";

export type GetDigestsMessage = { type: "get-digests"; digestId?: string; view?: boolean };
export type DigestSeenMessage = { type: "digest-seen"; digestId: string };
/**
 * Move rows to a section: one row from the keys or its checkbox, a whole group
 * from a lens. One message and one store write however many rows it names.
 */
export type DigestSetFateMessage = {
  type: "digest-set-fate";
  digestId: string;
  indexes: number[];
  /** null returns each row to the agent's fate. */
  fate: DigestFate | null;
};
/** Run a section's button: the section is named by its fate, and the fate decides the action. */
export type DigestActMessage = { type: "digest-act"; digestId: string; fate: DigestFate };
export type DigestUndoMessage = { type: "digest-undo"; digestId: string };
/** Put the latest Move to top's tabs back where they were. */
export type DigestUndoMoveMessage = { type: "digest-undo-move"; digestId: string };
/** Change a row's line. A field left out stays as it is; null returns it to the agent's. */
export type DigestEditLineMessage = {
  type: "digest-edit-line";
  digestId: string;
  index: number;
  text?: string | null;
  topic?: string | null;
};
/** Try again to take out the line a row left behind. */
export type DigestRemoveLineMessage = {
  type: "digest-remove-line";
  digestId: string;
  index: number;
};
export type DigestShowMessage = { type: "digest-show"; digestId: string; index: number };

export type DigestMessage =
  | GetDigestsMessage
  | DigestSeenMessage
  | DigestSetFateMessage
  | DigestActMessage
  | DigestEditLineMessage
  | DigestRemoveLineMessage
  | DigestUndoMessage
  | DigestUndoMoveMessage
  | DigestShowMessage;

export interface GetDigestsResponse {
  /** Newest first. */
  list: DigestSummary[];
  /** The requested digest, else the newest — only when `view` was asked for. */
  view?: DigestView;
}

export type DigestEditLineResponse = { ok: true } | { ok: false; error: string };

/**
 * What one press did about its section's lines. `reason`: why the first of
 * `failed` was not written. `service`: the app they were to be saved to instead.
 */
export interface DigestLinesDone {
  written: number;
  service?: SaveServiceId;
  failed: number;
  reason?: DigestRouteFailure;
}

/** Gullet's answer to a request for lines, or why there was none. */
export type DigestLinesAnswer =
  | { ok: true; lines: DigestLineResult[] }
  | { ok: false; reason: DigestRouteFailure };

export type DigestActResponse =
  | {
      ok: true;
      fate: DigestFate;
      action: DigestAction;
      /** Items moved or closed. */
      done: number;
      /** Set when the section had lines to write. */
      lines?: DigestLinesDone;
      outcomes: Array<{ index: number; outcome: DigestItemOutcome }>;
      batchId?: string;
    }
  | { ok: false; error: string };

export interface DigestActionDeps {
  opts: () => NormalizeOpts;
  liveTabs: () => Promise<LiveTab[]>;
  getTab: (tabId: number) => Promise<LiveTab | null>;
  readUndoLog: () => Promise<UndoBatch[]>;
  /** Close as one batch recorded as this digest's. */
  closeTabs: (tabIds: number[], digestId: string) => Promise<CloseOutcome>;
  /** Null when the batch is already gone. */
  undoClose: (batchId: string) => Promise<UndoCloseResult | null>;
  /**
   * Move these tabs, in this order, to the head of their window's unpinned
   * tabs. Answers where each sat before and which ones the engine really put
   * at the top.
   */
  moveToTop: (
    windowId: number,
    tabIds: number[],
  ) => Promise<{ from: TabPosition[]; landed: number[] }>;
  /** Put moved tabs back at their recorded indexes. */
  restoreOrder: (from: TabPosition[]) => Promise<{ restored: number; skipped: number }>;
  /** Ask Gullet to change these lines on disk. Never rejects. */
  writeLines: (request: {
    digestId: string;
    lines: DigestLineChange[];
  }) => Promise<DigestLinesAnswer>;
  /** The app the agent saves the user's reading to, or empty. */
  readingApp: () => string;
  /** The app `writeLines` has Gullet save the user's reading to, or empty. */
  readingService: () => SaveServiceId | "";
  pageFacts: () => Promise<PageFacts[]>;
  focusTab: (tabId: number) => Promise<void>;
  openUrl: (url: string) => Promise<void>;
}

export function isDigestMutation(type: string): boolean {
  return type !== "get-digests" && type.startsWith("digest-");
}

export class DigestActions {
  private readonly deps: DigestActionDeps;
  /** One request for lines at a time, each planned from the record the last one left. */
  private readonly lineQueue = createTaskQueue();

  constructor(deps: DigestActionDeps) {
    this.deps = deps;
  }

  async handle(msg: DigestMessage): Promise<unknown> {
    switch (msg.type) {
      case "get-digests":
        return this.get(msg);
      case "digest-seen":
        return this.seen(msg.digestId);
      case "digest-set-fate":
        return this.setFate(msg);
      case "digest-act":
        return this.act(msg.digestId, msg.fate);
      case "digest-edit-line":
        return this.editLine(msg);
      case "digest-remove-line":
        return this.removeLine(msg.digestId, msg.index);
      case "digest-undo":
        return this.undo(msg.digestId);
      case "digest-undo-move":
        return this.undoMove(msg.digestId);
      case "digest-show":
        return this.show(msg.digestId, msg.index);
    }
  }

  private async find(id: unknown): Promise<DigestRecord | null> {
    if (typeof id !== "string") return null;
    return (await readDigests()).find((d) => d.id === id) ?? null;
  }

  private async view(record: DigestRecord): Promise<DigestView> {
    const [live, log, facts] = await Promise.all([
      this.deps.liveTabs(),
      this.deps.readUndoLog(),
      this.deps.pageFacts().catch(() => []),
    ]);
    const view = buildDigestView(record, live, log, this.deps.opts(), {
      facts,
      readingApp: this.deps.readingApp(),
      readingService: this.deps.readingService(),
    });
    const receipt = digestReceipt(record, Date.now());
    return receipt ? { ...view, receipt } : view;
  }

  private async get(msg: GetDigestsMessage): Promise<GetDigestsResponse> {
    const list = await readDigests();
    const response: GetDigestsResponse = { list: list.map(summarizeDigest) };
    if (msg.view) {
      const record = list.find((d) => d.id === msg.digestId) ?? list[0];
      if (record) response.view = await this.view(record);
    }
    return response;
  }

  private async seen(id: string): Promise<{ ok: boolean }> {
    const updated = await updateDigest(id, (record) =>
      record.openedAt === undefined ? { ...record, openedAt: Date.now() } : null,
    );
    return { ok: updated !== null };
  }

  /**
   * Move rows. A row a close already took (and whose tab is still gone) is
   * locked: moving it would describe something that already happened as
   * something that has not, so it is left where it is and the rest move.
   * A null fate returns a row to the agent's. `moved` counts the rows whose
   * section changed. A line already written for the section a row left is taken
   * out afterwards, unawaited: the move stands whether or not Gullet is there.
   */
  private async setFate(msg: DigestSetFateMessage): Promise<{ ok: boolean; moved: number }> {
    const refused = { ok: false, moved: 0 };
    const fate = msg.fate;
    if (fate !== null && !(DIGEST_FATES as readonly string[]).includes(fate)) return refused;
    if (!Array.isArray(msg.indexes) || msg.indexes.length === 0) return refused;
    if (!msg.indexes.every((i) => Number.isInteger(i))) return refused;
    const record = await this.find(msg.digestId);
    if (!record) return refused;
    const view = await this.view(record);
    const wanted = new Set(msg.indexes.filter((i) => view.items[i] && !view.items[i]?.locked));
    if (wanted.size === 0) return refused;
    let moved = 0;
    const updated = await updateDigest(record.id, (current) => {
      moved = 0;
      const items = current.items.map((item, index) => {
        if (!wanted.has(index)) return item;
        const { userFate: _previous, ...rest } = item;
        const next = fate === null || fate === item.fate ? rest : { ...rest, userFate: fate };
        if (effectiveFate(next) === effectiveFate(item)) return next;
        moved += 1;
        return withoutLineFailure(next);
      });
      return moved === 0 ? null : { ...current, items };
    });
    if (updated === null) return refused;
    if (moved > 0) void this.changeLines(record.id, [...wanted], lineToRemove).catch(() => {});
    return { ok: true, moved };
  }

  /**
   * Bring some rows' lines to where they belong: `plan` says what each needs,
   * asked inside the queue so it never works from a record another request has
   * since changed. Answers null when no row needed anything.
   */
  private changeLines(
    id: string,
    indexes: readonly number[],
    plan: typeof lineToWrite,
  ): Promise<DigestLinesDone | null> {
    return this.lineQueue(async () => {
      const service = this.deps.readingService();
      const savesToApp = (c: DigestLineChange): boolean =>
        service !== "" && c.want?.fate === "read";
      let changes: DigestLineChange[] = [];
      // What is about to be asked for is on the record first: an answer that
      // never comes leaves a line nobody knew of, and this is how it is found.
      await updateDigest(id, (current) => {
        changes = indexes.flatMap((index) => {
          const item = current.items[index];
          const change = item ? plan(item, index) : null;
          return change ? [change] : [];
        });
        // A page sent to an app is on no disk, and saving it twice does no harm.
        const lines = changes.filter((c) => !savesToApp(c));
        return lines.some((c) => c.want) ? withLinesTried(current, lines) : null;
      });
      if (changes.length === 0) return null;
      const answer = await this.deps.writeLines({ digestId: id, lines: changes });
      const results: DigestLineResult[] = answer.ok
        ? answer.lines
        : changes.map(({ index }) => ({ index, state: "failed", reason: answer.reason }));
      await updateDigest(id, (current) => withLineResults(current, changes, results, Date.now()));
      announceDigestsChanged();
      const written = results.filter((r) => r.state === "written" || r.state === "saved").length;
      const failed = results.find((r) => r.state === "failed");
      return {
        written,
        ...(service && changes.some(savesToApp) ? { service } : {}),
        failed: changes.length - results.filter((r) => r.state !== "failed").length,
        ...(failed ? { reason: failed.reason } : {}),
      };
    });
  }

  /** Keep the user's words for a row's line. Nothing is written until its section's button. */
  private async editLine(msg: DigestEditLineMessage): Promise<DigestEditLineResponse> {
    const gone = { ok: false as const, error: "That row can no longer be edited." };
    const record = await this.find(msg.digestId);
    const row = record ? (await this.view(record)).items[msg.index] : undefined;
    if (!record || !row?.line || row.locked) return gone;

    const change: { text?: string | null; topic?: string | null } = {};
    if (msg.text !== undefined) {
      const text = typeof msg.text === "string" ? sanitizeDigestText(msg.text) : null;
      if (text !== null && text.length > DIGEST_LIMITS.reason) {
        return { ok: false, error: `The line can be at most ${DIGEST_LIMITS.reason} characters.` };
      }
      change.text = text || null;
    }
    if (msg.topic !== undefined) {
      const topic = typeof msg.topic === "string" ? msg.topic.trim() : null;
      const problem = topic ? digestTopicProblem(topic) : null;
      if (problem) return { ok: false, error: `That can’t name a note: it ${problem}.` };
      change.topic = topic || null;
    }
    const updated = await updateDigest(record.id, (current) => {
      const items = current.items.map((item, index) => {
        if (index !== msg.index) return item;
        const { userLine, ...rest } = item;
        const next: DigestUserLine = { ...userLine };
        if (change.text !== undefined) {
          delete next.text;
          if (change.text !== null && change.text !== item.reason) next.text = change.text;
        }
        if (change.topic !== undefined) {
          delete next.topic;
          const agents = wantedLine(rest)?.topic;
          if (change.topic !== null && change.topic !== agents) next.topic = change.topic;
        }
        const edited = Object.keys(next).length > 0 ? { ...rest, userLine: next } : rest;
        return withoutLineFailure(edited);
      });
      return { ...current, items };
    });
    return updated ? { ok: true } : gone;
  }

  private async removeLine(id: string, index: number): Promise<{ ok: boolean }> {
    const record = await this.find(id);
    if (!record?.items[index]) return { ok: false };
    const done = await this.changeLines(record.id, [index], lineToRemove);
    return { ok: done !== null && done.failed === 0 };
  }

  async act(id: string, fate: DigestFate): Promise<DigestActResponse> {
    const action = (DIGEST_FATES as readonly string[]).includes(fate) ? sectionAction(fate) : null;
    if (action === null) return { ok: false, error: "That section has no action." };
    const lines = await this.writeSection(id, fate);
    // Read after the lines were written: the gate closes a row on what is now on
    // the record, so a line that failed, or was edited meanwhile, holds its tab.
    const record = await this.find(id);
    if (!record) return { ok: false, error: "That digest is no longer stored." };
    const wrote = lines?.written ? { [lines.service ? "saved" : "wrote"]: lines.written } : {};
    const opts = this.deps.opts();
    const live = await this.deps.liveTabs();
    const plan = planDigestAction(record, fate, live, opts, this.deps.readingApp());

    // The last look, immediately before acting: anything that navigated, got
    // pinned, or became active since the plan is left alone and says why.
    const outcomes = [...plan.skipped];
    const targets = [];
    for (const target of plan.targets) {
      const refused = recheckTarget(target, await this.deps.getTab(target.tabId), action, opts);
      if (refused) outcomes.push({ index: target.index, outcome: refused });
      else targets.push(target);
    }

    const startedAt = Date.now();
    let done = 0;
    let batchId: string | undefined;

    if (action === "top") {
      const moved = await this.moveToTop(targets);
      outcomes.push(...moved.outcomes);
      done = moved.outcomes.filter((o) => o.outcome === "moved").length;
      outcomes.sort((a, b) => a.index - b.index);
      const entry = { startedAt, at: Date.now(), ...wrote, outcomes, from: moved.from };
      await updateDigest(record.id, (current) => withMove(current, entry)).catch((err) =>
        console.warn("[tabglutton] digest: could not record a move", String(err?.name ?? "")),
      );
      announceDigestsChanged();
      return { ok: true, fate, action, done, ...(lines ? { lines } : {}), outcomes };
    } else if (targets.length > 0) {
      // Intent first. If the write after the close is lost, the panel finds the
      // batch again from this `startedAt` and the undo log (`findCloseBatch`);
      // if this write fails, nothing has been closed yet.
      const intent = await updateDigest(record.id, (current) =>
        withClose(current, { startedAt, fate, outcomes: [] }),
      );
      if (!intent) return { ok: false, error: "That digest is no longer stored." };
      const ids = targets.map((t) => t.tabId);
      const result = await this.deps.closeTabs(ids, record.id);
      if (result.batchId !== null) batchId = result.batchId;
      const missing = new Set(result.missing);
      const open = new Set([...result.skipped, ...result.refused]);
      for (const t of targets) {
        const outcome = missing.has(t.tabId) ? "gone" : open.has(t.tabId) ? "failed" : "closed";
        outcomes.push({ index: t.index, outcome });
      }
      done = result.closed;
    }

    outcomes.sort((a, b) => a.index - b.index);
    const entry: DigestActionRecord = {
      startedAt,
      fate,
      at: Date.now(),
      ...wrote,
      ...(batchId ? { batchId } : {}),
      outcomes,
    };
    // A lost write here is recoverable: the undo log still holds the batch.
    await updateDigest(record.id, (current) => withClose(current, entry)).catch((err) =>
      console.warn("[tabglutton] digest: could not record an action", String(err?.name ?? "")),
    );
    announceDigestsChanged();
    return {
      ok: true,
      fate,
      action,
      done,
      ...(lines ? { lines } : {}),
      outcomes,
      ...(batchId ? { batchId } : {}),
    };
  }

  /**
   * The press on a section is the approval of its lines. Every row there gets
   * one, whether or not its tab is still open; a row a close already took had
   * its say.
   */
  private async writeSection(id: string, fate: DigestFate): Promise<DigestLinesDone | null> {
    const record = await this.find(id);
    if (!record) return null;
    const { items } = await this.view(record);
    const due = items.filter((i) => i.effectiveFate === fate && i.line?.pending && !i.locked);
    if (due.length === 0) return null;
    return this.changeLines(
      id,
      due.map((i) => i.index),
      // Approved as it read in this section: a row moved since is not written.
      (item, index) => (effectiveFate(item) === fate ? lineToWrite(item, index) : null),
    );
  }

  /**
   * One `moveToTop` per window, each tab in the digest's order. A window whose
   * move throws leaves its tabs where they were, reported `failed`; only tabs
   * the engine really put at the top count as `moved` and are recorded for Undo.
   */
  private async moveToTop(targets: DigestTarget[]): Promise<{
    outcomes: Array<{ index: number; outcome: DigestItemOutcome }>;
    from: TabPosition[];
  }> {
    const byWindow = new Map<number, DigestTarget[]>();
    for (const t of [...targets].sort((a, b) => a.index - b.index)) {
      const list = byWindow.get(t.windowId);
      if (list) list.push(t);
      else byWindow.set(t.windowId, [t]);
    }
    const outcomes: Array<{ index: number; outcome: DigestItemOutcome }> = [];
    const from: TabPosition[] = [];
    for (const [windowId, list] of byWindow) {
      let landed = new Set<number>();
      try {
        const res = await this.deps.moveToTop(
          windowId,
          list.map((t) => t.tabId),
        );
        landed = new Set(res.landed);
        from.push(...res.from);
      } catch {
        // Nothing to record: a move that threw put nothing anywhere.
      }
      for (const t of list) {
        outcomes.push({ index: t.index, outcome: landed.has(t.tabId) ? "moved" : "failed" });
      }
    }
    return { outcomes, from };
  }

  /** Put the latest Move to top's tabs back, once. */
  private async undoMove(id: string): Promise<{ ok: boolean; restored: number; skipped: number }> {
    const record = await this.find(id);
    const top = record?.top;
    if (!record || !top || top.undoneAt !== undefined || top.from.length === 0) {
      return { ok: false, restored: 0, skipped: 0 };
    }
    // Spent before the tabs move, under the lock, so a double click cannot run
    // it twice and a newer Move to top is never undone by an older click.
    let claimed = false;
    await updateDigest(record.id, (current) => {
      if (current.top?.startedAt !== top.startedAt || current.top.undoneAt !== undefined) {
        return null;
      }
      claimed = true;
      return withMove(current, { ...current.top, undoneAt: Date.now() });
    });
    if (!claimed) return { ok: false, restored: 0, skipped: 0 };
    const res = await this.deps.restoreOrder(top.from);
    announceDigestsChanged();
    return { ok: true, ...res };
  }

  /** Reopen the newest close batch that still has something to reopen. */
  private async undo(id: string): Promise<{ ok: boolean; restored: number; failed: number }> {
    const record = await this.find(id);
    if (!record) return { ok: false, restored: 0, failed: 0 };
    const undo = (await this.view(record)).undo;
    if (!undo) return { ok: false, restored: 0, failed: 0 };
    const result = await this.deps.undoClose(undo.batchId);
    // Null: double-clicked, or undone from elsewhere first — the undo re-read
    // the log inside its lock and found the batch already gone.
    if (!result) return { ok: false, restored: 0, failed: 0 };
    announceDigestsChanged();
    return { ok: true, restored: result.restored, failed: result.failed };
  }

  /**
   * Bring a row's tab forward, or reopen its page when the tab is gone. Only
   * the extension-resolved tab or the stored http(s) URL, re-validated here —
   * nothing an agent wrote becomes an `<a href>`.
   */
  private async show(id: string, index: number): Promise<{ ok: boolean }> {
    const record = await this.find(id);
    if (!record) return { ok: false };
    const row = (await this.view(record)).items[index];
    if (!row) return { ok: false };
    if (row.tabId !== undefined) {
      await this.deps.focusTab(row.tabId);
      return { ok: true };
    }
    // A still-clipped URL (an item that never matched its tab) is not an
    // address; opening it would load a page that does not exist.
    if (row.url.endsWith("…")) return { ok: false };
    let url: URL;
    try {
      url = new URL(row.url);
    } catch {
      return { ok: false };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false };
    await this.deps.openUrl(url.href);
    return { ok: true };
  }
}

/** Browser-backed `getTab` for the recheck. */
export async function liveTabById(tabId: number): Promise<LiveTab | null> {
  try {
    return toLiveTab(await browser.tabs.get(tabId));
  } catch {
    return null;
  }
}
