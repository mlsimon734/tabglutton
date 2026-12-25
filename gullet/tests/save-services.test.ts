import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSaveServiceParams, parseSaveServiceResult } from "../../src/bridge-protocol.js";
import {
  createSaveServices,
  readwise,
  SaveError,
  type SaveFailure,
  type SaveService,
} from "../src/save-services.js";

const page = { url: "https://a.test/x", title: "A page", reason: "Worth it." };
const signal = new AbortController().signal;

/** Answers in order, and what was asked. */
function http(...answers: Array<Response | Error>) {
  const asked: Array<{ method: string; url: string; body: unknown; auth: string | null }> = [];
  const fake = (async (url: string, init: RequestInit) => {
    asked.push({
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init.headers).get("Authorization"),
    });
    const next = answers.shift();
    if (!next || next instanceof Error) throw next ?? new Error("nothing left to answer");
    return next;
  }) as unknown as typeof fetch;
  return { asked, service: readwise(fake) };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const empty = (status: number) => new Response(null, { status });

async function failure(run: Promise<unknown>): Promise<SaveFailure | "other"> {
  try {
    await run;
  } catch (err) {
    return err instanceof SaveError ? err.reason : "other";
  }
  throw new Error("expected a failure");
}

describe("readwise", () => {
  test("a token is accepted on 204 and nothing else", async () => {
    const ok = http(empty(204));
    await ok.service.check("k", signal);
    expect(ok.asked).toEqual([
      { method: "GET", url: "https://readwise.io/api/v2/auth/", body: undefined, auth: "Token k" },
    ]);
    expect(await failure(http(empty(401)).service.check("k", signal))).toBe("key-rejected");
    expect(await failure(http(empty(200)).service.check("k", signal))).toBe("app-refused");
    expect(await failure(http(empty(503)).service.check("k", signal))).toBe("app-unreachable");
  });

  test("a new page is saved, then given the approved line as its note", async () => {
    const { asked, service } = http(json(201, { id: "01ab" }), json(200, {}));
    expect(await service.save(page, "k", signal)).toEqual({ noted: true });
    expect(asked.map(({ method, url, body }) => ({ method, url, body }))).toEqual([
      {
        method: "POST",
        url: "https://readwise.io/api/v3/save/",
        body: { url: page.url, title: page.title, saved_using: "Tabglutton" },
      },
      {
        method: "PATCH",
        url: "https://readwise.io/api/v3/update/01ab/",
        body: { notes: page.reason },
      },
    ]);
  });

  test("a page already there counts, and its note is left alone", async () => {
    const { asked, service } = http(json(200, { id: "01ab" }));
    expect(await service.save(page, "k", signal)).toEqual({ noted: false });
    expect(asked).toHaveLength(1);
  });

  test("a note that fails does not unsave the page", async () => {
    for (const second of [empty(429), new Error("down")]) {
      expect(await http(json(201, { id: "a" }), second).service.save(page, "k", signal)).toEqual({
        noted: false,
      });
    }
  });

  test("anything short of a confirmed document is a failure", async () => {
    const save = (answer: Response | Error) =>
      failure(http(answer).service.save(page, "k", signal));
    expect(await save(empty(429))).toBe("app-busy");
    expect(await save(empty(403))).toBe("key-rejected");
    expect(await save(empty(400))).toBe("app-refused");
    expect(await save(empty(302))).toBe("app-refused");
    expect(await save(json(201, {}))).toBe("app-refused");
    expect(await save(new Response("<html>", { status: 200 }))).toBe("app-refused");
    expect(await save(json(201, { id: "../x" }))).toBe("app-refused");
    expect(await save(new Error("down"))).toBe("other");
  });
});

describe("createSaveServices", () => {
  let configDir: string;
  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "tg-services-"));
  });
  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  const service = (extra: Partial<SaveService> = {}): SaveService => ({
    check: async (key) => {
      if (key !== "good") throw new SaveError("key-rejected");
    },
    save: async () => ({ noted: true }),
    ...extra,
  });
  const make = (readwise = service(), now?: () => number) =>
    createSaveServices({ configDir, services: { readwise }, ...(now ? { now } : {}) });
  const pages = (n: number) =>
    Array.from({ length: n }, (_, index) => ({ index, page: { ...page, title: String(index) } }));

  test("a key is kept only once the app accepts it, readable by its owner alone", async () => {
    const services = make();
    const file = join(configDir, "services", "readwise");
    const ask = (key?: string | null) =>
      services.manage({ service: "readwise", ...(key === undefined ? {} : { key }) });

    expect(await ask()).toEqual({ connected: false, reason: "not-connected" });
    expect(await ask("bad")).toEqual({ connected: false, reason: "key-rejected" });
    expect(await ask()).toEqual({ connected: false, reason: "not-connected" });

    expect(await ask("good")).toEqual({ connected: true });
    expect(await readFile(file, "utf8")).toBe("good\n");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(configDir, "services"))).mode & 0o777).toBe(0o700);
    expect(await readdir(join(configDir, "services"))).toEqual(["readwise"]);
    expect(await ask()).toEqual({ connected: true });

    // A bad replacement leaves the working key where it is.
    expect(await ask("bad")).toEqual({ connected: false, reason: "key-rejected" });
    expect(await ask()).toEqual({ connected: true });

    expect(await ask(null)).toEqual({ connected: false, reason: "not-connected" });
    expect(await ask(null)).toEqual({ connected: false, reason: "not-connected" });
    expect(await readdir(join(configDir, "services"))).toEqual([]);
  });

  test("nothing is sent without a key", async () => {
    let calls = 0;
    const services = make(service({ save: async () => ({ noted: ++calls > 0 }) }));
    expect(await services.save("readwise", pages(2))).toEqual([
      { index: 0, state: "failed", reason: "not-connected" },
      { index: 1, state: "failed", reason: "not-connected" },
    ]);
    expect(calls).toBe(0);
  });

  test("one page the app refuses does not stop the rest", async () => {
    const services = make(
      service({
        save: async ({ title }) => {
          if (title === "1") throw new SaveError("app-refused");
          return { noted: true };
        },
      }),
    );
    await services.manage({ service: "readwise", key: "good" });
    const states = (await services.save("readwise", pages(8))).map((r) => r.state);
    expect(states.filter((s) => s === "saved")).toHaveLength(7);
    expect(states[1]).toBe("failed");
  });

  test("a rate limit, a dead key or no answer ends the press", async () => {
    for (const [thrown, reason] of [
      [new SaveError("app-busy"), "app-busy"],
      [new SaveError("key-rejected"), "key-rejected"],
      [new TypeError("fetch failed"), "app-unreachable"],
    ] as const) {
      let calls = 0;
      const services = make(
        service({
          save: async () => {
            calls += 1;
            throw thrown;
          },
        }),
      );
      await services.manage({ service: "readwise", key: "good" });
      const results = await services.save("readwise", pages(20));
      expect(results.map((r) => r.state === "failed" && r.reason)).toEqual(
        Array.from({ length: 20 }, () => reason),
      );
      expect(calls).toBeLessThanOrEqual(4);
    }
  });

  test("a press that runs long leaves the rest for the next one", async () => {
    let clock = 0;
    const services = make(
      service({
        save: async () => {
          clock += 3_000;
          return { noted: true };
        },
      }),
      () => clock,
    );
    await services.manage({ service: "readwise", key: "good" });
    const results = await services.save("readwise", pages(12));
    expect(results[0]?.state).toBe("saved");
    expect(results.at(-1)).toEqual({ index: 11, state: "failed", reason: "app-busy" });
  });
});

describe("save_service on the wire", () => {
  test("a key is one printable word, and a missing key is not a cleared one", () => {
    expect(parseSaveServiceParams({ service: "readwise" })).toEqual({ service: "readwise" });
    expect(parseSaveServiceParams({ service: "readwise", key: null }).key).toBeNull();
    expect(parseSaveServiceParams({ service: "readwise", key: "aB3" }).key).toBe("aB3");
    for (const key of ["", "a b", "a\r\nX: y", "é", 7, "x".repeat(513)]) {
      expect(() => parseSaveServiceParams({ service: "readwise", key })).toThrow("key");
    }
    expect(() => parseSaveServiceParams({ service: "toString" })).toThrow("service");
  });

  test("an answer that does not parse is no answer", () => {
    expect(parseSaveServiceResult({ connected: true })).toEqual({ connected: true });
    expect(parseSaveServiceResult({ connected: false, reason: "key-rejected" })).toEqual({
      connected: false,
      reason: "key-rejected",
    });
    expect(parseSaveServiceResult("x")).toEqual({ connected: false, reason: "no-answer" });
  });
});
