import { afterEach, describe, expect, test } from "bun:test";
import { md5Hex } from "../src/md5.js";
import {
  attachPdfToLibraryItem,
  connectZotero,
  failureForStatus,
  saveCitationToZotero,
  ZOTERO_SAVE_CONCURRENCY,
  ZOTERO_LOCAL_ORIGIN,
  ZoteroError,
  zoteroReachability,
  type ZoteroFailureKind,
  type ZoteroAttachOptions,
  type ZoteroSaveOptions,
} from "../src/zotero.js";
import type { ZoteroCitation } from "../src/zotero-item.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Seen {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | Uint8Array | undefined;
  /** Whether the request carried a deadline. */
  timed: boolean;
}

type Handler = (req: Seen) => Response | undefined;

/**
 * A stand-in for Zotero's local API, answering the way server_localAPI.js does
 * at 10.0.6. Each test gets its own server id, because the client caches the
 * schema and collections per instance.
 */
type FakeCollection = { key: string; data: { name: string; parentCollection: string | false } };

function fakeZotero(
  serverId: string,
  override: Handler = () => undefined,
  seed: { collections?: FakeCollection[]; items?: Record<string, Record<string, unknown>> } = {},
): Seen[] {
  const seen: Seen[] = [];
  const items = new Map<string, Record<string, unknown>>(Object.entries(seed.items ?? {}));
  const collections: FakeCollection[] = [...(seed.collections ?? [])];
  let next = 0;
  const pendingMd5 = new Map<string, string>();
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Zotero-Server-ID": serverId, "Content-Type": "application/json" },
    });

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body =
      init?.body instanceof Uint8Array
        ? init.body
        : ((init?.body as string | undefined) ?? undefined);
    const req: Seen = {
      method: init?.method ?? "GET",
      path: url.pathname + url.search,
      headers,
      body,
      timed: init?.signal != null,
    };
    seen.push(req);
    if (url.origin !== ZOTERO_LOCAL_ORIGIN) throw new TypeError("unexpected origin");
    // server.js drops a browser-shaped request with no allow header: no status at all.
    if (headers["zotero-allowed-request"] !== "1") throw new TypeError("connection dropped");
    const answered = override(req);
    if (answered) return answered;

    if (req.method === "GET" && url.pathname === "/api/") return json({});
    if (req.method === "GET" && url.pathname === "/api/itemTypeFields") {
      return json(
        ["title", "abstractNote", "date", "DOI", "url", "accessDate", "pages"].map((field) => ({
          field,
        })),
      );
    }
    if (req.method !== "GET" && !url.pathname.startsWith("/api/local/uploads/")) {
      if (headers["zotero-server-id"] !== serverId) return new Response("", { status: 412 });
      if (headers["zotero-api-key"] !== "good-key") return new Response("", { status: 401 });
    }
    if (req.method === "GET" && url.pathname === "/api/users/0/collections/top") {
      return json(collections.filter((c) => c.data.parentCollection === false));
    }
    // The flat listing holds subcollections too, each naming its parent.
    if (req.method === "GET" && url.pathname === "/api/users/0/collections") {
      return json(collections);
    }
    if (req.method === "POST" && url.pathname === "/api/users/0/collections") {
      const [created] = JSON.parse(String(body)) as Array<{ name: string }>;
      const key = `C${(next += 1)}`;
      collections.push({ key, data: { name: created?.name ?? "", parentCollection: false } });
      return json({ successful: { "0": { key } }, failed: {} });
    }
    if (req.method === "POST" && url.pathname === "/api/users/0/items") {
      const [object] = JSON.parse(String(body)) as Array<Record<string, unknown>>;
      const key = `I${(next += 1)}`;
      items.set(key, { ...object });
      return json({ successful: { "0": { key } }, failed: {} });
    }
    const file = /^\/api\/users\/0\/items\/(\w+)\/file$/.exec(url.pathname);
    if (req.method === "POST" && file) {
      const params = new URLSearchParams(String(body));
      const itemKey = file[1] ?? "";
      if (params.has("upload")) {
        const item = items.get(itemKey);
        if (item) item.md5 = pendingMd5.get(params.get("upload") ?? "");
        return new Response(null, { status: 204 });
      }
      const uploadKey = `U${(next += 1)}`;
      pendingMd5.set(uploadKey, params.get("md5") ?? "");
      // Zotero builds this from the request's Host header; the client must use only its path.
      return json({ url: `http://localhost:23119/api/local/uploads/${uploadKey}`, uploadKey });
    }
    const upload = /^\/api\/local\/uploads\/(\w+)$/.exec(url.pathname);
    if (req.method === "POST" && upload) {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array();
      const expected = pendingMd5.get(upload[1] ?? "");
      return new Response(null, { status: md5Hex(bytes) === expected ? 201 : 412 });
    }
    // The search leaves child attachments out, as /items/top does; `everything`
    // matches any field, `titleCreatorYear` every word of the title. It keeps
    // trashed items, which the real one leaves out, so the client is tested
    // against the worse answer. Paged by `limit` and `start`.
    if (req.method === "GET" && url.pathname === "/api/users/0/items/top") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const everything = url.searchParams.get("qmode") === "everything";
      const hits = [...items].filter(([, data]) => {
        if (data.parentItem) return false;
        if (everything) {
          return Object.values(data).some(
            (v) => typeof v === "string" && v.toLowerCase().includes(q),
          );
        }
        const title = String(data.title ?? "").toLowerCase();
        return q.split(" ").every((word) => title.includes(word));
      });
      const start = Number(url.searchParams.get("start") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 25);
      return json(hits.slice(start, start + limit).map(([key, data]) => ({ key, data })));
    }
    const children = /^\/api\/users\/0\/items\/(\w+)\/children$/.exec(url.pathname);
    if (req.method === "GET" && children) {
      return json(
        [...items]
          .filter(([, data]) => data.parentItem === children[1])
          .map(([key, data]) => ({ key, data })),
      );
    }
    const item = /^\/api\/users\/0\/items\/(\w+)$/.exec(url.pathname);
    if (req.method === "GET" && item) {
      const data = items.get(item[1] ?? "");
      return data ? json({ key: item[1], data }) : new Response("", { status: 404 });
    }
    return new Response("unhandled", { status: 500 });
  }) as typeof fetch;
  return seen;
}

const PDF = new TextEncoder().encode("%PDF-1.7 tiny but real enough");

/** One paper; a `variant` makes a different one, with its own title and DOI. */
function paper(pdfUrl?: string, variant = ""): ZoteroCitation {
  return {
    item: {
      itemType: "conferencePaper",
      title: `BERT${variant}`,
      creators: [{ creatorType: "author", firstName: "Jacob", lastName: "Devlin" }],
      DOI: `10.18653/v1/N19-1423${variant}`,
      // Not in the fake schema: must be dropped, not sent.
      proceedingsTitle: "NAACL",
    },
    ...(pdfUrl ? { pdfUrl } : {}),
  };
}

async function kindOf(promise: Promise<unknown>): Promise<ZoteroFailureKind | "resolved"> {
  try {
    await promise;
    return "resolved";
  } catch (err) {
    if (err instanceof ZoteroError) return err.kind;
    throw err;
  }
}

describe("failureForStatus()", () => {
  test.each([
    [401, "write", "key-rejected"],
    [403, "read", "api-disabled"],
    [403, "write", "refused"],
    [412, "write", "server-changed"],
    [429, "write", "rate-limited"],
    [428, "write", "refused"],
    [500, "read", "refused"],
  ] as const)("%i on a %s is %s", (status, phase, kind) => {
    expect(failureForStatus(status, phase)).toBe(kind);
  });
});

describe("saveCitationToZotero()", () => {
  test("files the item into the collection, attaches the PDF, and reads both back", async () => {
    const seen = fakeZotero("S-happy");
    const receipt = await saveCitationToZotero(paper("https://aclanthology.org/N19-1423.pdf"), {
      key: "good-key",
      collection: "Tabglutton test",
      fetchPdf: async () => PDF,
    });
    expect(receipt).toEqual({
      itemKey: expect.any(String),
      pdf: "attached",
      collection: "Tabglutton test",
    });

    // Every request carries the allow header, or Zotero would have dropped it.
    expect(seen.every((req) => req.headers["zotero-allowed-request"] === "1")).toBe(true);
    const created = seen.find((req) => req.path === "/api/users/0/items" && req.method === "POST");
    const sent = JSON.parse(String(created?.body)) as Array<Record<string, unknown>>;
    expect(sent[0]?.proceedingsTitle).toBeUndefined();
    expect(sent[0]?.DOI).toBe("10.18653/v1/N19-1423");
    expect(sent[0]?.collections).toEqual(["C1"]);
    // The bytes went to Zotero's path on our own origin, never to the host it named.
    expect(seen.some((req) => req.path.startsWith("/api/local/uploads/"))).toBe(true);
  });

  test("creates a missing collection once, however many saves race for it", async () => {
    const seen = fakeZotero("S-race");
    const options = { key: "good-key", collection: "Papers", fetchPdf: async () => PDF };
    await Promise.all(
      [1, 2, 3].map((n) => saveCitationToZotero(paper(undefined, ` ${n}`), options)),
    );
    const creates = seen.filter(
      (req) => req.method === "POST" && req.path === "/api/users/0/collections",
    );
    expect(creates.length).toBe(1);
  });

  test("a collection deleted between saves is looked up again, not served from memory", async () => {
    let deleted = false;
    const seen = fakeZotero("S-deleted", (req) =>
      deleted && req.path.startsWith("/api/users/0/collections/top")
        ? new Response("[]", { status: 200, headers: { "Zotero-Server-ID": "S-deleted" } })
        : undefined,
    );
    const options = { key: "good-key", collection: "Papers", fetchPdf: async () => PDF };
    await saveCitationToZotero(paper(), options);
    deleted = true;
    await saveCitationToZotero(paper(undefined, " 2"), options);
    const items = seen
      .filter((req) => req.method === "POST" && req.path === "/api/users/0/items")
      .map((req) => (JSON.parse(String(req.body)) as Array<{ collections?: string[] }>)[0]);
    expect(items.map((item) => item?.collections)).toEqual([["C1"], ["C3"]]);
  });

  describe("a collection named for one save", () => {
    const shelf: FakeCollection[] = [
      { key: "TOP", data: { name: "Read/Later", parentCollection: false } },
      { key: "V", data: { name: "Vision", parentCollection: false } },
      { key: "VD", data: { name: "Diffusion", parentCollection: "V" } },
    ];
    const posts = (seen: Seen[], path: string): Seen[] =>
      seen.filter((req) => req.method === "POST" && req.path === path);

    test("files into the existing subcollection the path names, and reports its path", async () => {
      const seen = fakeZotero("S-path", undefined, { collections: shelf });
      const receipt = await saveCitationToZotero(paper(), {
        key: "good-key",
        collection: "Setting default",
        collectionPath: "Vision/Diffusion",
        fetchPdf: async () => PDF,
      });
      expect(receipt.collection).toBe("Vision/Diffusion");
      const [created] = posts(seen, "/api/users/0/items");
      expect(JSON.parse(String(created?.body))[0]?.collections).toEqual(["VD"]);
      // The setting's collection is neither looked up nor created.
      expect(posts(seen, "/api/users/0/collections").length).toBe(0);
    });

    test("a top-level name with a slash in it is one collection", async () => {
      fakeZotero("S-slash", undefined, { collections: shelf });
      const receipt = await saveCitationToZotero(paper(), {
        key: "good-key",
        collection: "",
        collectionPath: "Read/Later",
        fetchPdf: async () => PDF,
      });
      expect(receipt.collection).toBe("Read/Later");
    });

    test("a path that names nothing files nothing and creates nothing", async () => {
      const seen = fakeZotero("S-missing", undefined, { collections: shelf });
      const failure = saveCitationToZotero(paper(), {
        key: "good-key",
        collection: "",
        collectionPath: "Vision/Transformers",
        fetchPdf: async () => PDF,
      });
      expect(await kindOf(failure)).toBe("collection");
      expect(seen.filter((req) => req.method === "POST").length).toBe(0);
    });
  });

  describe("a paper already in the library", () => {
    const shelf: FakeCollection[] = [
      { key: "V", data: { name: "Vision", parentCollection: false } },
      { key: "L", data: { name: "Language", parentCollection: false } },
    ];
    // Saved by the Zotero Connector: resolver-prefixed DOI in another case,
    // filed in Language, with its PDF as a linked file that carries no MD5.
    const library = {
      OLD: {
        itemType: "conferencePaper",
        title: "BERT",
        DOI: "https://doi.org/10.18653/V1/N19-1423",
        creators: [{ creatorType: "author", lastName: "Devlin" }],
        collections: ["L"],
      },
      PDF: {
        itemType: "attachment",
        parentItem: "OLD",
        linkMode: "linked_file",
        contentType: "application/pdf",
      },
    };
    const writes = (seen: Seen[]): Seen[] => seen.filter((req) => req.method !== "GET");
    const save = (options: Partial<ZoteroSaveOptions> = {}) =>
      saveCitationToZotero(paper("https://example.org/paper.pdf"), {
        key: "good-key",
        collection: "",
        fetchPdf: async () => PDF,
        ...options,
      });

    test("is reported, with its PDF, and nothing is written", async () => {
      const seen = fakeZotero("S-exists", undefined, { collections: shelf, items: library });
      expect(await save({ collection: "Not there yet" })).toEqual({
        itemKey: "OLD",
        existing: true,
        matchedBy: "doi",
        pdf: "attached",
      });
      // Not even the setting's missing collection is created.
      expect(writes(seen)).toEqual([]);
    });

    test("reports the collection it is in, and says when a named one was not applied", async () => {
      fakeZotero("S-exists-in", undefined, { collections: shelf, items: library });
      expect((await save({ collectionPath: "Language" })).collection).toBe("Language");
      const seen = fakeZotero("S-exists-out", undefined, { collections: shelf, items: library });
      const receipt = await save({ collectionPath: "Vision" });
      expect(receipt.collection).toBeUndefined();
      expect(receipt.collectionNote).toContain('not added to the collection "Vision"');
      expect(writes(seen)).toEqual([]);
    });

    test("two saves of one paper in flight file it once", async () => {
      const seen = fakeZotero("S-twice");
      const options = { key: "good-key", collection: "", fetchPdf: async () => PDF };
      const receipts = await Promise.all([1, 2].map(() => saveCitationToZotero(paper(), options)));
      expect(
        seen.filter((req) => req.method === "POST" && req.path === "/api/users/0/items").length,
      ).toBe(1);
      expect(receipts[1]).toMatchObject({ itemKey: receipts[0]?.itemKey, existing: true });
    });

    test("no two saves linked only by an arXiv id both create", async () => {
      const seen = fakeZotero("S-arxiv-race");
      const options = { key: "good-key", collection: "", fetchPdf: async () => PDF };
      const v1: ZoteroCitation = {
        item: {
          itemType: "preprint",
          title: "Old title",
          creators: [],
          url: "https://arxiv.org/abs/1706.03762",
        },
      };
      const v5: ZoteroCitation = {
        item: {
          itemType: "preprint",
          title: "New title",
          creators: [],
          archiveID: "arXiv:1706.03762v5",
        },
      };
      const receipts = await Promise.all([v1, v5].map((c) => saveCitationToZotero(c, options)));
      expect(
        seen.filter((req) => req.method === "POST" && req.path === "/api/users/0/items").length,
      ).toBe(1);
      expect(receipts[1]).toMatchObject({ existing: true, matchedBy: "arxiv" });
    });

    test("a report on an item still being filed waits for its PDF", async () => {
      fakeZotero("S-inflight");
      const slowPdf = async (): Promise<Uint8Array<ArrayBuffer>> => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return PDF;
      };
      const options = { key: "good-key", collection: "", fetchPdf: slowPdf };
      const pdfUrl = "https://example.org/paper.pdf";
      const receipts = await Promise.all(
        [1, 2].map(() => saveCitationToZotero(paper(pdfUrl), options)),
      );
      expect(receipts[0]?.pdf).toBe("attached");
      expect(receipts[1]).toMatchObject({ existing: true, pdf: "attached" });
    });

    test("an item found only by its arXiv URL, under another title, is the paper", async () => {
      fakeZotero("S-arxiv-url", undefined, {
        items: {
          OLD: {
            itemType: "preprint",
            title: "A v1 title",
            url: "http://arxiv.org/abs/1706.03762",
          },
        },
      });
      const citation: ZoteroCitation = {
        item: {
          itemType: "preprint",
          title: "Attention Is All You Need",
          creators: [],
          DOI: "10.48550/arXiv.1706.03762",
        },
      };
      expect(
        await saveCitationToZotero(citation, {
          key: "good-key",
          collection: "",
          fetchPdf: async () => PDF,
        }),
      ).toMatchObject({ itemKey: "OLD", existing: true, matchedBy: "arxiv" });
    });

    test("found past the first page of a broad title search", async () => {
      const crowd = Object.fromEntries(
        Array.from({ length: 150 }, (_, i) => [
          `N${i}`,
          { itemType: "journalArticle", title: `BERT ${i}`, creators: [{ lastName: "Other" }] },
        ]),
      );
      fakeZotero("S-paged", undefined, {
        items: { ...crowd, LAST: { ...library.OLD, DOI: "" } },
      });
      const citation = paper();
      citation.item.DOI = "";
      expect(
        await saveCitationToZotero(citation, {
          key: "good-key",
          collection: "",
          fetchPdf: async () => PDF,
        }),
      ).toMatchObject({ itemKey: "LAST", matchedBy: "title" });
    });

    test("a missing per-call path fails as it does for a new paper, writing nothing", async () => {
      const seen = fakeZotero("S-exists-missing", undefined, {
        collections: shelf,
        items: library,
      });
      expect(await kindOf(save({ collectionPath: "Vision/Nope" }))).toBe("collection");
      expect(writes(seen)).toEqual([]);
    });

    test("a paper already there without a PDF says the page's PDF was not attached", async () => {
      fakeZotero("S-exists-nopdf", undefined, { items: { OLD: library.OLD } });
      const receipt = await save();
      expect(receipt).toMatchObject({ existing: true, pdf: "none" });
      expect(receipt.pdfNote).toContain("without a PDF");
    });

    test("a PDF attachment with no file here is not claimed to be either cause", async () => {
      fakeZotero("S-exists-nolocal", undefined, {
        items: {
          OLD: library.OLD,
          NOFILE23: {
            itemType: "attachment",
            parentItem: "OLD",
            linkMode: "imported_url",
            contentType: "application/pdf",
          },
        },
      });
      const receipt = await save();
      expect(receipt).toMatchObject({ existing: true, pdf: "none" });
      expect(receipt.pdfNote).toContain("no file on this machine");
      expect(receipt.pdfNote).toContain("zotero_attach_pdf");
    });

    test("a paper only in the trash is filed again", async () => {
      const seen = fakeZotero("S-trash", undefined, {
        items: { OLD: { ...library.OLD, deleted: true } },
      });
      expect((await save()).existing).toBeUndefined();
      expect(seen.some((req) => req.method === "POST" && req.path === "/api/users/0/items")).toBe(
        true,
      );
    });

    test("a search Zotero refuses fails the save rather than filing blind", async () => {
      const seen = fakeZotero("S-nosearch", (req) =>
        req.path.startsWith("/api/users/0/items/top")
          ? new Response("", { status: 500 })
          : undefined,
      );
      expect(await kindOf(save())).toBe("refused");
      expect(writes(seen)).toEqual([]);
    });
  });

  test("a title Zotero stores normalized still reads back as the one sent", async () => {
    const decomposed = "Cafe\u0301 au lait";
    fakeZotero("S-nfc", (req) =>
      req.method === "GET" && /^\/api\/users\/0\/items\/\w+$/.test(req.path)
        ? new Response(JSON.stringify({ data: { title: decomposed.normalize() } }), {
            status: 200,
            headers: { "Zotero-Server-ID": "S-nfc" },
          })
        : undefined,
    );
    const citation = paper();
    citation.item.title = decomposed;
    const receipt = await saveCitationToZotero(citation, {
      key: "good-key",
      collection: "",
      fetchPdf: async () => PDF,
    });
    expect(receipt.pdf).toBe("none");
  });

  test("a blank collection files into the library root", async () => {
    const seen = fakeZotero("S-root");
    await saveCitationToZotero(paper(), {
      key: "good-key",
      collection: " ",
      fetchPdf: async () => PDF,
    });
    expect(seen.some((req) => req.path.includes("/collections"))).toBe(false);
  });

  test("a PDF that cannot be had leaves the saved item, and says why", async () => {
    fakeZotero("S-nopdf");
    const receipt = await saveCitationToZotero(paper("https://example.org/paper.pdf"), {
      key: "good-key",
      collection: "",
      fetchPdf: async () => new TextEncoder().encode("<html>Just a moment...</html>"),
    });
    expect(receipt.pdf).toBe("failed");
    expect(receipt.pdfNote).toContain("did not return a PDF");
  });

  test("a key refused mid-PDF fails the PDF, not the item already in the library", async () => {
    fakeZotero("S-midpdf", (req) =>
      req.method === "POST" && /\/items\/\w+\/file$/.test(req.path)
        ? new Response("", { status: 401 })
        : undefined,
    );
    const receipt = await saveCitationToZotero(paper("https://example.org/paper.pdf"), {
      key: "good-key",
      collection: "",
      fetchPdf: async () => PDF,
    });
    expect(receipt.pdf).toBe("failed");
    expect(receipt.pdfNote).toContain("Connect to Zotero");
  });

  test("no key is not connected, and nothing is written", async () => {
    const seen = fakeZotero("S-nokey");
    expect(
      await kindOf(
        saveCitationToZotero(paper(), { key: "", collection: "", fetchPdf: async () => PDF }),
      ),
    ).toBe("not-connected");
    expect(seen.length).toBe(0);
  });

  test("a key Zotero no longer knows is key-rejected", async () => {
    fakeZotero("S-badkey");
    expect(
      await kindOf(
        saveCitationToZotero(paper(), { key: "stale", collection: "", fetchPdf: async () => PDF }),
      ),
    ).toBe("key-rejected");
  });

  test("the local API switched off is api-disabled", async () => {
    fakeZotero("S-off", (req) =>
      req.path === "/api/" ? new Response("Local API is not enabled", { status: 403 }) : undefined,
    );
    expect(
      await kindOf(
        saveCitationToZotero(paper(), {
          key: "good-key",
          collection: "",
          fetchPdf: async () => PDF,
        }),
      ),
    ).toBe("api-disabled");
  });

  test("every request of a save carries a deadline, and one that passes is unreachable", async () => {
    const seen = fakeZotero("S-timed");
    await saveCitationToZotero(paper(), {
      key: "good-key",
      collection: "",
      fetchPdf: async () => PDF,
    });
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.every((r) => r.timed)).toBe(true);

    globalThis.fetch = (async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as unknown as typeof fetch;
    expect(
      await kindOf(
        saveCitationToZotero(paper(), {
          key: "good-key",
          collection: "",
          fetchPdf: async () => PDF,
        }),
      ),
    ).toBe("unreachable");
  });

  test("no answer at all is unreachable", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(
      await kindOf(
        saveCitationToZotero(paper(), {
          key: "good-key",
          collection: "",
          fetchPdf: async () => PDF,
        }),
      ),
    ).toBe("unreachable");
  });

  test("an item that reads back different is not a save", async () => {
    fakeZotero("S-mismatch", (req) =>
      req.method === "GET" && /^\/api\/users\/0\/items\/\w+$/.test(req.path)
        ? new Response(JSON.stringify({ data: { title: "Something else" } }), {
            status: 200,
            headers: { "Zotero-Server-ID": "S-mismatch" },
          })
        : undefined,
    );
    expect(
      await kindOf(
        saveCitationToZotero(paper(), {
          key: "good-key",
          collection: "",
          fetchPdf: async () => PDF,
        }),
      ),
    ).toBe("refused");
  });
});

describe("attachPdfToLibraryItem()", () => {
  const PAPER = "PAPER234";
  const paperData = {
    itemType: "preprint",
    title: "Attention Is All You Need",
    creators: [{ creatorType: "author", lastName: "Vaswani" }],
    url: "https://arxiv.org/abs/1706.03762",
    DOI: "10.48550/arXiv.1706.03762",
  };
  const options: ZoteroAttachOptions = {
    key: "good-key",
    fetchPdf: async () => PDF,
    pdfAddress: async () => ({ url: "https://arxiv.org/pdf/1706.03762" }),
  };
  const attachmentPosts = (seen: Seen[]): Seen[] =>
    seen.filter(
      (req) =>
        req.method === "POST" &&
        req.path === "/api/users/0/items" &&
        String(req.body).includes('"attachment"'),
    );

  test("attaches the PDF the item's own data leads to, and says where it came from", async () => {
    const seen = fakeZotero("S-attach", undefined, { items: { [PAPER]: paperData } });
    expect(await attachPdfToLibraryItem({ itemKey: PAPER }, options)).toEqual({
      itemKey: PAPER,
      title: "Attention Is All You Need",
      pdf: "attached",
      pdfUrl: "https://arxiv.org/pdf/1706.03762",
    });
    expect(attachmentPosts(seen).length).toBe(1);
  });

  test("an item holding a PDF file is left alone, linked files included", async () => {
    const seen = fakeZotero("S-has", undefined, {
      items: {
        [PAPER]: paperData,
        LINKED23: {
          itemType: "attachment",
          parentItem: PAPER,
          linkMode: "linked_file",
          contentType: "application/pdf",
        },
      },
    });
    expect((await attachPdfToLibraryItem({ itemKey: PAPER }, options)).pdf).toBe(
      "already-attached",
    );
    expect(seen.filter((req) => req.method !== "GET")).toEqual([]);
  });

  // Fresh per test: the fake records an upload on the seeded object itself.
  const noLocalFile = (): Record<string, Record<string, unknown>> => ({
    [PAPER]: paperData,
    EMPTY234: {
      itemType: "attachment",
      parentItem: PAPER,
      linkMode: "imported_url",
      contentType: "application/pdf",
    },
  });
  const refuseUpload =
    (serverId: string, text: string) =>
    (req: Seen): Response | undefined =>
      req.path === "/api/users/0/items/EMPTY234/file"
        ? new Response(text, { status: 412, headers: { "Zotero-Server-ID": serverId } })
        : undefined;

  test("an attachment whose upload never arrived is filled, not joined by a second", async () => {
    const seen = fakeZotero("S-empty", undefined, { items: noLocalFile() });
    expect((await attachPdfToLibraryItem({ itemKey: PAPER }, options)).pdf).toBe("attached");
    expect(attachmentPosts(seen)).toEqual([]);
    expect(seen.some((req) => req.path === "/api/users/0/items/EMPTY234/file")).toBe(true);
  });

  test("an attachment whose file synced elsewhere is already attached, not a changed server", async () => {
    const seen = fakeZotero(
      "S-synced",
      refuseUpload("S-synced", "If-None-Match: * set but file exists"),
      { items: noLocalFile() },
    );
    const receipt = await attachPdfToLibraryItem({ itemKey: PAPER }, options);
    expect(receipt.pdf).toBe("already-attached");
    expect(receipt.pdfNote).toContain("not downloaded on this machine");
    expect(attachmentPosts(seen)).toEqual([]);
    expect(seen.some((req) => req.path.startsWith("/api/local/uploads/"))).toBe(false);
  });

  test("a server-id 412 on the same request is still a changed server", async () => {
    fakeZotero("S-sid", refuseUpload("S-sid", "Zotero-Server-ID does not match this server"), {
      items: noLocalFile(),
    });
    expect(await kindOf(attachPdfToLibraryItem({ itemKey: PAPER }, options))).toBe(
      "server-changed",
    );
  });

  test("a DOI named with a resolver prefix finds the item", async () => {
    fakeZotero("S-prefix", undefined, {
      items: { [PAPER]: { ...paperData, url: "", DOI: "10.18653/v1/N19-1423" } },
    });
    expect(
      (await attachPdfToLibraryItem({ doi: "https://doi.org/10.18653/v1/N19-1423" }, options))
        .itemKey,
    ).toBe(PAPER);
  });

  test("a DOI two items carry is refused, listing both keys", async () => {
    fakeZotero("S-twodoi", undefined, {
      items: { [PAPER]: paperData, COPY2345: { ...paperData, title: "Copy" } },
    });
    const failure = attachPdfToLibraryItem({ doi: "10.48550/arXiv.1706.03762" }, options);
    expect(await kindOf(failure)).toBe("item");
    await expect(failure).rejects.toThrow(`${PAPER}, COPY2345`);
  });

  test("a note, a trashed item, or an unknown key attaches nothing", async () => {
    const seen = fakeZotero("S-notpaper", undefined, {
      items: {
        NOTE2345: { itemType: "note", note: "x" },
        TRASH234: { ...paperData, deleted: true },
      },
    });
    for (const itemKey of ["NOTE2345", "TRASH234", "GONE2345", "../../x"]) {
      expect(await kindOf(attachPdfToLibraryItem({ itemKey }, options))).toBe("item");
    }
    expect(seen.filter((req) => req.method !== "GET")).toEqual([]);
  });

  test("waits for the item's own save still attaching its PDF, then finds it there", async () => {
    const seen = fakeZotero("S-wait");
    const slow = async (): Promise<Uint8Array<ArrayBuffer>> => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return PDF;
    };
    const save = saveCitationToZotero(paper("https://example.org/paper.pdf"), {
      key: "good-key",
      collection: "",
      fetchPdf: slow,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const attach = attachPdfToLibraryItem({ doi: "10.18653/v1/N19-1423" }, options);
    expect((await save).pdf).toBe("attached");
    expect((await attach).pdf).toBe("already-attached");
    expect(attachmentPosts(seen).length).toBe(1);
  });

  // Reports on a paper already there wait for the item's writer; inside the
  // pool, enough of them would hold every slot while the attach waits for one.
  test("an attach queued behind a full pool of saves of its paper still runs", async () => {
    fakeZotero("S-full");
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const pdfUrl = "https://example.org/paper.pdf";
    const first = saveCitationToZotero(paper(pdfUrl), {
      key: "good-key",
      collection: "",
      fetchPdf: async () => (await gate, PDF),
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const attach = attachPdfToLibraryItem({ doi: "10.18653/v1/N19-1423" }, options);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const others = Array.from({ length: ZOTERO_SAVE_CONCURRENCY * 2 }, () =>
      saveCitationToZotero(paper(pdfUrl), {
        key: "good-key",
        collection: "",
        fetchPdf: async () => PDF,
      }),
    );
    release();
    expect((await attach).pdf).toBe("already-attached");
    for (const receipt of await Promise.all([first, ...others]))
      expect(receipt.itemKey).toBeTruthy();
  });
});

describe("connectZotero()", () => {
  const authorize = (serverId: string, answer: Response): void => {
    fakeZotero(serverId, (req) => (req.path === "/api/local/authorize" ? answer : undefined));
  };

  test("Always Allow returns the key", async () => {
    authorize("S-c1", new Response(JSON.stringify({ key: "k1", remember: true }), { status: 200 }));
    expect(await connectZotero()).toEqual({ kind: "connected", key: "k1" });
  });

  test("Allow once returns no key: it would be spent by the first of a save's writes", async () => {
    authorize(
      "S-c2",
      new Response(JSON.stringify({ key: "k2", remember: false }), { status: 200 }),
    );
    expect(await connectZotero()).toEqual({ kind: "once" });
  });

  test("only the request waiting on the user's answer has no deadline", async () => {
    const seen: Seen[] = [];
    fakeZotero("S-c5", (req) => {
      seen.push(req);
      return req.path === "/api/local/authorize"
        ? new Response(JSON.stringify({ key: "k5", remember: true }), { status: 200 })
        : undefined;
    });
    await connectZotero();
    expect(seen.map((r) => [r.path, r.timed])).toEqual([
      ["/api/", true],
      ["/api/local/authorize", false],
    ]);
  });

  test("Deny is denied, and Zotero's rate limit is rate-limited", async () => {
    authorize("S-c3", new Response("", { status: 403 }));
    expect(await kindOf(connectZotero())).toBe("denied");
    authorize("S-c4", new Response("", { status: 429 }));
    expect(await kindOf(connectZotero())).toBe("rate-limited");
  });
});

describe("zoteroReachability()", () => {
  test("ready, switched off, or not there", async () => {
    fakeZotero("S-r1");
    expect(await zoteroReachability()).toBe("ready");
    fakeZotero("S-r2", (req) =>
      req.path === "/api/" ? new Response("", { status: 403 }) : undefined,
    );
    expect(await zoteroReachability()).toBe("api-disabled");
    globalThis.fetch = (async () => {
      throw new TypeError("refused");
    }) as unknown as typeof fetch;
    expect(await zoteroReachability()).toBe("unreachable");
  });
});
