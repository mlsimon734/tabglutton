// Task queues and pools: how many callers may touch a shared resource at once.
//
// The bridge serves requests concurrently — `bridge-client.ts` dispatches every
// incoming frame as its own `void this.onMessage(...)`, and the hub deliberately
// lets several agent sessions share one browser connection — so any bridge
// method touching a resource that belongs to the *browser* rather than to the
// request has to say so. Today that is the undo log in `storage.local` (a
// read-modify-write two closes can interleave and lose) and the OS clipboard the
// Obsidian handoff borrows.
//
// Not every shared resource wants one caller, though. Zotero's local API serves
// concurrent writes, each its own request, so what the Zotero dispatch needs is
// a ceiling on the request rate and the PDFs held in flight rather than a queue,
// and `createTaskPool` is that ceiling.
//
// Pure, so the ordering and error-isolation rules are unit-testable.

/** Runs tasks one at a time, in call order. See `createTaskQueue`. */
export type TaskQueue = <T>(task: () => Promise<T>) => Promise<T>;

/** Runs tasks with a bounded number in flight. See `createTaskPool`. */
export type TaskPool = <T>(task: () => Promise<T>) => Promise<T>;

/**
 * A queue that runs each task to completion before starting the next, in the
 * order they were enqueued.
 *
 * A rejecting task is delivered to its own caller and to nobody else: the queue
 * keeps running, and the next task starts as if the failure had been a success.
 * That matters because these guard shared state — one clip that cannot reach the
 * clipboard must not wedge every later clip, and one close that fails to record
 * must not strand the undo log behind it.
 */
export function createTaskQueue(): TaskQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.then(task);
    // Swallowed here rather than at the call site: `tail` exists only to order
    // the next task, so a rejection travelling down it would both stop the queue
    // and surface as an unhandled rejection nobody can act on. The caller still
    // sees the real one, through `next`.
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  };
}

/**
 * A pool that keeps at most `limit` tasks running, starting them in call order.
 *
 * It carries `createTaskQueue`'s contract with a ceiling in place of the queue's
 * one slot: a rejecting task is delivered to its own caller and to nobody else,
 * and it frees its slot exactly as a fulfilling one does. It is *not* that queue
 * at `limit === 1` — the queue always defers to a microtask (`tail.then`), while
 * a pool with a free slot enters the task synchronously.
 *
 * A freed slot is handed straight to the longest-waiting caller rather than
 * released and re-taken. Releasing it first would let a caller arriving in the
 * same tick claim it ahead of that waiter and put `limit + 1` tasks in flight —
 * which is the one thing a caller passes a limit to prevent.
 */
export function createTaskPool(limit: number): TaskPool {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`A task pool needs a positive whole limit, not ${limit}.`);
  }
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running < limit) {
      running += 1;
    } else {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

/** Folds a change into a stored value. See `createBatchedStore`. */
export type BatchedStore<S> = (change: (state: S) => S) => Promise<void>;

/**
 * A queue for one stored value that folds every change arriving while a write
 * is pending into that write: one read, every change applied in call order,
 * one write. Forty cmd-clicks land as forty tab events within a few
 * milliseconds, and a read-modify-write each would be forty whole-value writes
 * of the same key.
 *
 * Changes are pure functions of the state. One that throws is rejected to its
 * own caller and skipped, and the rest of its batch still lands; a read or
 * write that fails rejects the whole batch, and the next batch starts afresh.
 * `write` is skipped when no change returned a new value, and is handed the
 * value it replaces so it can skip whatever part did not change.
 */
export function createBatchedStore<S>(
  read: () => Promise<S>,
  write: (state: S, before: S) => Promise<void>,
): BatchedStore<S> {
  const queue = createTaskQueue();
  type Pending = { change: (state: S) => S; resolve: () => void; reject: (err: unknown) => void };
  let batch: Pending[] = [];
  const flush = async (): Promise<void> => {
    const taken = batch;
    batch = [];
    const applied: Pending[] = [];
    const refused = new Set<Pending>();
    try {
      const before: S = await read();
      let state: S = before;
      for (const item of taken) {
        try {
          state = item.change(state);
          applied.push(item);
        } catch (err) {
          refused.add(item);
          item.reject(err);
        }
      }
      if (state !== before) await write(state, before);
      for (const item of applied) item.resolve();
    } catch (err) {
      for (const item of taken) if (!refused.has(item)) item.reject(err);
    }
  };
  return (change) =>
    new Promise<void>((resolve, reject) => {
      batch.push({ change, resolve, reject });
      if (batch.length === 1) void queue(flush);
    });
}

/** Here rather than beside its callers because both halves import it — the
 * Obsidian handoff pacing in the extension, the election loop in the sidecar —
 * and this module is the one they already share. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
