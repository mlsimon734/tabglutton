import { describe, expect, test } from "bun:test";
import { createLoadWatch } from "../src/load-watch.js";
import { delay } from "../src/serialize.js";

function watch() {
  let loaded = 0;
  const w = createLoadWatch(() => void (loaded += 1), 10);
  return { w, loaded: () => loaded };
}

describe("createLoadWatch()", () => {
  test("ignores the complete Firefox sends before a woken tab starts loading", async () => {
    const { w, loaded } = watch();
    w.reloading();
    w.status("complete");
    w.status("loading");
    await delay(20);
    expect(loaded()).toBe(0);
    w.status("complete");
    expect(loaded()).toBe(1);
  });

  test("a tab that was already loading is done at its complete", () => {
    const { w, loaded } = watch();
    w.status("complete");
    expect(loaded()).toBe(1);
  });

  test("a complete that nothing follows still counts", async () => {
    const { w, loaded } = watch();
    w.reloading();
    w.status("complete");
    expect(loaded()).toBe(0);
    await delay(20);
    expect(loaded()).toBe(1);
  });

  test("a stopped watch reports nothing", async () => {
    const { w, loaded } = watch();
    w.reloading();
    w.status("complete");
    w.stop();
    await delay(20);
    expect(loaded()).toBe(0);
  });
});
