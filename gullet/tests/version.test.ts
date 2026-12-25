// The one thing standing between an upgrade and a stale hub serving it.
//
// A lagging constant keeps a stale detached hub alive (docs/ENGINEERING.md
// §Detached hub). `scripts/sync-gullet-version.ts` syncs it on release; this
// catches it if that ever stops running.

import { test, expect } from "bun:test";
import { GULLET_VERSION } from "../src/version.js";

test("GULLET_VERSION matches gullet/package.json", async () => {
  const pkg = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
    version: string;
  };
  expect(GULLET_VERSION).toBe(pkg.version);
});

// An installed plugin updates only when its version moves, so one that lags the
// package would leave users on the old skill beside the new server.
test("the plugin's version matches gullet/package.json", async () => {
  const pkg = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as {
    version: string;
  };
  const plugin = (await Bun.file(
    new URL("../.claude-plugin/plugin.json", import.meta.url),
  ).json()) as { version: string };
  expect(plugin.version).toBe(pkg.version);
});
