import { describe, expect, test } from "bun:test";
import type { BridgeStatus } from "../src/bridge-client.js";
import {
  agentSnippets,
  bridgeStatusLine,
  gulletLaunchCommand,
  type StatusContext,
  type StatusLine,
} from "../src/bridge-setup.js";

const auto: StatusContext = { enabled: true, portMode: "auto", fixedPort: 4589, version: "0.5.5" };
const fixed: StatusContext = { ...auto, portMode: "fixed", fixedPort: 20317 };

function text(line: StatusLine): string {
  return line.pieces.map((p) => (typeof p === "string" ? p : `\`${p.code}\``)).join("");
}

describe("gulletLaunchCommand", () => {
  test("adds the port only when it is fixed", () => {
    expect(gulletLaunchCommand("auto", 20317)).toBe("bunx tabglutton-gullet");
    expect(gulletLaunchCommand("fixed", 20317)).toBe("bunx tabglutton-gullet --port 20317");
  });
});

describe("agentSnippets", () => {
  test("installs the plugin when the port is automatic", () => {
    expect(agentSnippets("auto", 20317).map((s) => s.text)).toEqual([
      "claude plugin marketplace add mlsimon734/tabglutton\nclaude plugin install tabglutton@tabglutton",
      "codex plugin marketplace add mlsimon734/tabglutton\ncodex plugin add tabglutton@tabglutton",
    ]);
  });

  test("registers Gullet by hand on a fixed port, which the plugin cannot carry", () => {
    const [claude, codex] = agentSnippets("fixed", 20317);
    expect(claude?.text).toBe(
      "claude mcp add --scope user tabglutton -- bunx tabglutton-gullet --port 20317",
    );
    expect(codex?.text).toContain('args = ["tabglutton-gullet", "--port", "20317"]');
    expect(codex?.text.startsWith("[mcp_servers.tabglutton]")).toBe(true);
  });
});

describe("bridgeStatusLine", () => {
  test("every status gets a sentence, and its words never say sidecar or hub", () => {
    const all: BridgeStatus[] = [
      "disabled",
      "idle",
      "connecting",
      "connected",
      "port-conflict",
      "incompatible-sidecar",
      "needs-access",
    ];
    for (const status of all) {
      for (const ctx of [auto, fixed]) {
        const line = bridgeStatusLine(status, ctx);
        expect(text(line).length).toBeGreaterThan(0);
        // A command to paste is code, not copy: only the words are held to it.
        const said = line.pieces.filter((p) => typeof p === "string").join("");
        expect(said).not.toMatch(/sidecar/i);
        expect(said).not.toMatch(/\bhub\b/i);
      }
    }
  });

  test("no Gullet found names the command to run", () => {
    const line = bridgeStatusLine("idle", auto);
    expect(line.tone).toBe("wait");
    expect(text(line)).toBe(
      "No Gullet found. Start an agent session that has it (step 3), or run `bunx tabglutton-gullet` in a terminal.",
    );
  });

  test("on a fixed port the remedy carries the port", () => {
    expect(text(bridgeStatusLine("idle", fixed))).toContain(
      "`bunx tabglutton-gullet --port 20317`",
    );
    const conflict = bridgeStatusLine("port-conflict", fixed);
    expect(conflict.tone).toBe("fault");
    expect(text(conflict)).toContain("Port 20317 is in use");
  });

  test("connected says the port it found", () => {
    const line = bridgeStatusLine("connected", { ...auto, port: 17483 });
    expect(line).toEqual({ tone: "live", pieces: ["Connected on port 17483."] });
  });

  test("a version mismatch names the version to update to", () => {
    const line = bridgeStatusLine("incompatible-sidecar", auto);
    expect(line.tone).toBe("fault");
    expect(text(line)).toContain("Update it to 0.5.5");
  });

  test("switched on before the background answers reads as looking, not off", () => {
    expect(bridgeStatusLine("disabled", auto).tone).toBe("wait");
    expect(bridgeStatusLine("disabled", { ...auto, enabled: false })).toEqual({
      tone: "off",
      pieces: ["Off."],
    });
  });
});
