// Running the clipper in a tab: what each clock covers, and how many tabs parse
// at once. Pure (the injections are handed in), so the timing is unit-testable.
//
// `scripting.executeScript` does not settle until the document reaches
// `document_idle`, so on a page whose parser is stuck behind a slow script it
// can wait for as long as that script takes. One 10s clock started before the
// first injection got both cases wrong: awaiting the injection outlived the
// clock, so a stuck page hung until Gullet gave up at 45s, and time spent
// waiting for the page or for other tabs' parses was charged to a read that had
// not begun. docs/ENGINEERING.md §Reading tabs.

import { errorMessage } from "./bridge-protocol.js";
import type { ClipPayload } from "./clip-format.js";
import { createTaskPool } from "./serialize.js";

export interface ExtractReply {
  ok: boolean;
  payload?: ClipPayload;
  error?: string;
  /** Age of the document that was read, in ms since its navigation began. */
  documentAgeMs?: number;
}

export interface TabExtractorDeps {
  /** Settles once the tab's document accepts a script. */
  whenInjectable: (tabId: number) => Promise<unknown>;
  /** Starts the clipper; its answer comes back through `deliver`. */
  start: (tabId: number, requestId: string) => Promise<unknown>;
}

export interface TabExtractorLimits {
  /** How long a page may take to accept a script. */
  injectableMs: number;
  /** How long one extraction may take once it has started. */
  extractMs: number;
  /** How many extractions run at once, over every caller. */
  concurrency: number;
}

export interface TabExtractor {
  /**
   * `deadline` (epoch ms) is the caller's own, over everything here including
   * the wait for a slot. Never rejects.
   */
  extract: (tabId: number, deadline?: number) => Promise<ExtractReply>;
  /** Hand over an answer. False when nothing was waiting for it. */
  deliver: (requestId: string, reply: ExtractReply) => boolean;
}

/**
 * `promise`, or `onTimeout()` once `ms` has passed. The loser is ignored. No
 * limit means no timer: `setTimeout` turns an infinite delay into none at all.
 */
function within<T>(promise: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  if (ms === Number.POSITIVE_INFINITY) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resolve(onTimeout()), Math.max(0, ms));
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

const seconds = (ms: number): string => `${Math.max(1, Math.round(ms / 1000))} seconds`;

export function createTabExtractor(
  deps: TabExtractorDeps,
  limits: TabExtractorLimits,
): TabExtractor {
  const pool = createTaskPool(limits.concurrency);
  const pending = new Map<string, (reply: ExtractReply) => void>();
  const inFlight = new Map<number, Promise<ExtractReply>>();

  async function runClipper(tabId: number, budgetMs: number): Promise<ExtractReply> {
    const requestId = crypto.randomUUID();
    const answer = new Promise<ExtractReply>((resolve, reject) => {
      pending.set(requestId, resolve);
      // Only a refused injection matters here: a started one answers by message.
      deps.start(tabId, requestId).catch(reject);
    });
    try {
      return await within(answer, budgetMs, () => ({
        ok: false,
        error: `The page did not finish being read within ${seconds(budgetMs)}.`,
      }));
    } finally {
      pending.delete(requestId);
    }
  }

  async function attempt(tabId: number, deadline: number): Promise<ExtractReply> {
    const left = (): number => deadline - Date.now();
    try {
      // Outside the pool: a page that is still loading costs nothing to wait
      // for, and must not hold a slot that a loaded one could use.
      const loadBudget = Math.min(limits.injectableMs, left());
      const injectable = await within(
        deps.whenInjectable(tabId).then(() => true),
        loadBudget,
        () => false,
      );
      if (!injectable) {
        return {
          ok: false,
          error: `The page was still loading after ${seconds(loadBudget)}, so it could not be read. It may be waiting on a slow or stuck request; read it again once it has loaded.`,
        };
      }

      const queueBudget = left();
      let abandoned = false;
      return await within(
        pool(async (): Promise<ExtractReply> => {
          if (abandoned) return { ok: false };
          return runClipper(tabId, Math.min(limits.extractMs, left()));
        }),
        queueBudget,
        () => {
          abandoned = true;
          return {
            ok: false,
            error: `Other tabs were still being read after ${seconds(queueBudget)}, so this one was not finished. Read it again, with fewer reads at once.`,
          };
        },
      );
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  }

  return {
    extract(tabId, deadline = Number.POSITIVE_INFINITY) {
      // Overlapping reads of one tab share an extraction. The request id reaches
      // the clipper through a page global, so a second read would overwrite the
      // first one's id before its clipper had read it, and the first would wait
      // out its clock for an answer sent under the other's name. An agent that
      // retries a slow read does exactly this.
      const running = inFlight.get(tabId);
      if (running) {
        // The one joined runs to its own caller's deadline, which may be later.
        const budget = deadline - Date.now();
        return within(running, budget, () => ({
          ok: false,
          error: `The page did not finish being read within ${seconds(budget)}.`,
        }));
      }
      const reply = attempt(tabId, deadline).finally(() => inFlight.delete(tabId));
      inFlight.set(tabId, reply);
      return reply;
    },
    deliver(requestId, reply) {
      const resolve = pending.get(requestId);
      if (!resolve) return false;
      resolve(reply);
      return true;
    },
  };
}
