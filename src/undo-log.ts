// Undo trail for every close, whoever made it: an agent, a digest, Dedup,
// Devour, a site rule, or the user's own row × and Close. Closing is the one
// thing done to a tab that cannot be trivially reversed, so every close batch is
// recorded before `tabs.remove` runs (`src/tab-close.ts`, the only closer).
//
// Kept as pure functions over a plain array so the retention rules are
// unit-testable; the storage.local read/write lives in tab-close.ts.

import type { ClosedTabEntry } from "./bridge-protocol.js";

export const UNDO_LOG_KEY = "bridgeUndoLog";

/**
 * Who closed a batch. Shown to the user (the full view's Recent), and what keeps
 * an agent's id-less `undo_close` off the user's own closes.
 */
export const CLOSE_ORIGINS = ["agent", "digest", "dedup", "devour", "rule", "you"] as const;
export type CloseOrigin = (typeof CLOSE_ORIGINS)[number];

export interface UndoBatch {
  id: string;
  closedAt: number;
  by: CloseOrigin;
  /** The digest whose Close this was; `by` is then `"digest"`. */
  digestId?: string;
  entries: ClosedTabEntry[];
}

export interface UndoLogLimits {
  maxBatches: number;
  maxEntries: number;
}

/**
 * Retention: newest-first, bounded on both batch count and total entries. Sized
 * for a week of heavy use now that every close is logged: a row × is a batch of
 * one, so the batch cap is the loose one and the entry cap bounds storage — at
 * 3,000 realistic entries the key serializes to about 750 KB and parses in
 * under half a millisecond (Chrome's `storage.local` holds 10 MB).
 */
const DEFAULT_LIMITS: UndoLogLimits = { maxBatches: 500, maxEntries: 3000 };

/**
 * Prepend `batch` and drop the oldest batches until both limits hold. A single
 * batch larger than `maxEntries` is kept whole — truncating it would make the
 * undo silently partial, which is worse than briefly exceeding the budget.
 */
export function appendBatch(
  log: readonly UndoBatch[],
  batch: UndoBatch,
  limits: UndoLogLimits = DEFAULT_LIMITS,
): UndoBatch[] {
  const next = [batch, ...log].slice(0, Math.max(1, limits.maxBatches));
  const kept: UndoBatch[] = [];
  let entries = 0;
  for (const candidate of next) {
    if (kept.length > 0 && entries + candidate.entries.length > limits.maxEntries) break;
    kept.push(candidate);
    entries += candidate.entries.length;
  }
  return kept;
}

/**
 * The named batch, whoever closed it; with no id, the newest batch an **agent**
 * closed. An id-less `undo_close` is an agent asking for "my last close", and
 * the newest batch overall may be the user's own row ×.
 */
export function findBatch(log: readonly UndoBatch[], batchId?: string): UndoBatch | null {
  if (batchId === undefined) return log.find((b) => b.by === "agent") ?? null;
  return log.find((b) => b.id === batchId) ?? null;
}

export function removeBatch(log: readonly UndoBatch[], batchId: string): UndoBatch[] {
  return log.filter((b) => b.id !== batchId);
}

/**
 * Narrow a batch to the entries that are still closed, after a partial undo.
 * Tabs that could not be reopened (a restricted URL, a transient failure) stay
 * in the log so the same batch id can be retried; a batch with nothing left is
 * dropped. Position is preserved, so a retry still finds it under its own id.
 */
export function retainEntries(
  log: readonly UndoBatch[],
  batchId: string,
  entries: readonly ClosedTabEntry[],
): UndoBatch[] {
  if (entries.length === 0) return removeBatch(log, batchId);
  return log.map((b) => (b.id === batchId ? { ...b, entries: [...entries] } : b));
}

/**
 * Storage is user-editable and survives upgrades — validate what comes back. A
 * batch written before closes carried their origin came through the bridge,
 * the only closer that logged anything then, so it reads as an agent's.
 */
export function parseUndoLog(raw: unknown): UndoBatch[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isUndoBatch).map((b) => (isCloseOrigin(b.by) ? b : { ...b, by: "agent" }));
}

function isCloseOrigin(value: unknown): value is CloseOrigin {
  return (CLOSE_ORIGINS as readonly unknown[]).includes(value);
}

function isUndoBatch(value: unknown): value is UndoBatch {
  if (!value || typeof value !== "object") return false;
  const batch = value as Partial<UndoBatch>;
  return (
    typeof batch.id === "string" &&
    typeof batch.closedAt === "number" &&
    (batch.digestId === undefined || typeof batch.digestId === "string") &&
    Array.isArray(batch.entries) &&
    batch.entries.every(isClosedTabEntry)
  );
}

function isClosedTabEntry(value: unknown): value is ClosedTabEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ClosedTabEntry>;
  return typeof entry.url === "string" && typeof entry.title === "string";
}
