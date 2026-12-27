// Apps Gullet saves pages to itself, on the user's press in the Digest panel.
//
// Every app is one `SaveService`: how to test its key, and how to save one page.
// The rest is shared and knows no app by name: where keys are kept, how many
// saves run at once, when a press gives up, and what a failure is called. To add
// one, name it in `SAVE_SERVICES` (src/bridge-protocol.ts) and put its two calls
// in `SERVICES` below. docs/BRIDGE.md §Save services.
//
// A save counts only once the app itself has confirmed the page, because the
// page's tab closes on it.

import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  asRecord,
  type DigestLineItem,
  type DigestLineResult,
  type DigestRouteFailure,
  type SaveServiceId,
  type SaveServiceParams,
  type SaveServiceResult,
} from "../../src/bridge-protocol.js";
import { createTaskPool, createTaskQueue } from "../../src/serialize.js";

export type SaveFailure = Extract<
  DigestRouteFailure,
  "not-connected" | "key-rejected" | "app-busy" | "app-unreachable" | "app-refused"
>;

/** Thrown by a service. Anything else it throws reads as `app-unreachable`. */
export class SaveError extends Error {
  constructor(readonly reason: SaveFailure) {
    super(reason);
  }
}

/** What an app is given: the page's address and title, and the line the user approved for it. */
export type SavePage = Pick<DigestLineItem, "url" | "title" | "reason">;

export interface SaveService {
  /** Resolve when the app accepts `key`; throw `SaveError` otherwise. */
  check: (key: string, signal: AbortSignal) => Promise<void>;
  /**
   * Resolve once the app has confirmed it holds the page. Must be safe to call
   * again for a page it already has, and must change nothing the user put there.
   * `noted`: the line is on the page in the app too.
   */
  save: (page: SavePage, key: string, signal: AbortSignal) => Promise<{ noted: boolean }>;
}

/** Turn an HTTP answer that is not a success into its failure. */
export function failureForStatus(status: number): SaveFailure {
  if (status === 401 || status === 403) return "key-rejected";
  if (status === 429) return "app-busy";
  return status >= 500 ? "app-unreachable" : "app-refused";
}

/** Readwise Reader's API: https://readwise.io/reader_api */
export function readwise(http: typeof fetch = fetch): SaveService {
  const call = (
    method: string,
    path: string,
    key: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<Response> =>
    http(`https://readwise.io/api${path}`, {
      method,
      headers: {
        Authorization: `Token ${key}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A redirect is no confirmation, and must not carry the token elsewhere.
      redirect: "manual",
      signal,
    });

  return {
    check: async (key, signal) => {
      const res = await call("GET", "/v2/auth/", key, signal);
      if (res.status !== 204) throw new SaveError(failureForStatus(res.status));
    },
    save: async ({ url, title, reason }, key, signal) => {
      const res = await call("POST", "/v3/save/", key, signal, {
        url,
        title,
        saved_using: "Tabglutton",
      });
      // 201 is a new document, 200 one that was already there.
      if (res.status !== 201 && res.status !== 200) {
        throw new SaveError(failureForStatus(res.status));
      }
      const id = asRecord(await res.json().catch(() => null))?.id;
      if (typeof id !== "string" || !/^\w+$/.test(id)) throw new SaveError("app-refused");
      // The API does not say whether saving again replaces a document's note, so
      // the line is put only on a document this call created.
      if (res.status === 200) return { noted: false };
      // No words to add: the page is all there was to save.
      if (!reason) return { noted: true };
      const noted = await call("PATCH", `/v3/update/${id}/`, key, signal, { notes: reason }).then(
        (r) => r.ok,
        () => false,
      );
      return { noted };
    },
  };
}

const SERVICES: Readonly<Record<SaveServiceId, SaveService>> = {
  readwise: readwise(),
};

/** Saves in flight at once. */
const SAVE_CONCURRENCY = 4;
/**
 * No save starts later than this into a press, and none runs longer than
 * `SAVE_TIMEOUT_MS`: together under the 20 s the extension waits for an answer
 * (`HUB_REQUEST_TIMEOUT_MS`). What is left over says `app-busy`.
 */
const SAVE_START_BUDGET_MS = 11_000;
const SAVE_TIMEOUT_MS = 7_000;

export interface SaveServicesOptions {
  /** Tabglutton's config directory; each key is a file in its `services/`. */
  configDir: string;
  services?: Readonly<Record<SaveServiceId, SaveService>>;
  now?: () => number;
}

export interface SaveServices {
  /** Settings' request: connect, forget, or ask after an app. */
  manage: (params: SaveServiceParams) => Promise<SaveServiceResult>;
  save: (
    service: SaveServiceId,
    pages: ReadonlyArray<{ index: number; page: SavePage }>,
  ) => Promise<DigestLineResult[]>;
}

function reasonOf(err: unknown): SaveFailure {
  return err instanceof SaveError ? err.reason : "app-unreachable";
}

export function createSaveServices(options: SaveServicesOptions): SaveServices {
  const { configDir, services = SERVICES, now = Date.now } = options;
  const dir = join(configDir, "services");
  const keyFile = (service: SaveServiceId): string => join(dir, service);
  const keyQueue = createTaskQueue();

  /** Read for every request: a detached hub outlives a key by hours. */
  const readKey = async (service: SaveServiceId): Promise<string> => {
    const key = (await readFile(keyFile(service), "utf8").catch(() => "")).trim();
    if (!key) throw new SaveError("not-connected");
    return key;
  };

  const writeKey = async (service: SaveServiceId, key: string): Promise<void> => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = `${keyFile(service)}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temp, `${key}\n`, { flag: "wx", mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, keyFile(service));
    } finally {
      await unlink(temp).catch(() => {});
    }
  };

  return {
    manage: ({ service, key }) =>
      keyQueue(async () => {
        if (key === null) {
          await unlink(keyFile(service)).catch((err: unknown) => {
            if (asRecord(err)?.code !== "ENOENT") throw err;
          });
          return { connected: false, reason: "not-connected" };
        }
        try {
          const candidate = key ?? (await readKey(service));
          await services[service].check(candidate, AbortSignal.timeout(SAVE_TIMEOUT_MS));
        } catch (err) {
          return { connected: false, reason: reasonOf(err) };
        }
        if (key !== undefined) {
          try {
            await writeKey(service, key);
          } catch {
            return { connected: false, reason: "write-error" };
          }
        }
        return { connected: true };
      }),

    save: async (service, pages) => {
      const deadline = now() + SAVE_START_BUDGET_MS;
      const pool = createTaskPool(SAVE_CONCURRENCY);
      // A failure that is about the app and not the page ends the press: every
      // page after it would fail the same way, or make a rate limit worse.
      let stopped: SaveFailure | null = null;
      let key = "";
      try {
        key = await readKey(service);
      } catch (err) {
        stopped = reasonOf(err);
      }
      return Promise.all(
        pages.map(({ index, page }) =>
          pool(async (): Promise<DigestLineResult> => {
            if (stopped === null && now() >= deadline) stopped = "app-busy";
            if (stopped !== null) return { index, state: "failed", reason: stopped };
            try {
              const { noted } = await services[service].save(
                page,
                key,
                AbortSignal.timeout(SAVE_TIMEOUT_MS),
              );
              return { index, state: "saved", service, noted };
            } catch (err) {
              const reason = reasonOf(err);
              if (reason !== "app-refused") stopped ??= reason;
              return { index, state: "failed", reason };
            }
          }),
        ),
      );
    },
  };
}
