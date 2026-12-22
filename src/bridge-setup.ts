// What the Settings page says about the agent bridge: the status sentence under
// "Confirm it connected", and the snippets that register Gullet with an agent.
// Pure, so every sentence a user can be shown is pinned by a test. The page only
// renders what comes back.
//
// Each status says what to do next, because the page is where someone lands when
// the agent says "no browser is connected". "Sidecar" and "hub" stay out of it:
// those are words for the docs and the diagnostics, not for the person setting
// this up.

import type { BridgeStatus } from "./bridge-client.js";

/** The command an agent runs to start Gullet. */
export const GULLET_COMMAND = "bunx";
export const GULLET_PACKAGE = "tabglutton-gullet";

/**
 * A run of text, or a bit of it set as code. The page writes each piece with
 * `textContent`, so nothing here is ever parsed as markup.
 */
export type StatusPiece = string | { code: string };

/**
 * `live` is connected, `fault` will not resolve by waiting, `wait` will, and
 * `off` is the bridge switched off.
 */
export type StatusTone = "live" | "fault" | "wait" | "off";

export interface StatusLine {
  tone: StatusTone;
  pieces: StatusPiece[];
}

export interface StatusContext {
  /** The switch as the page shows it, which can run ahead of the background. */
  enabled: boolean;
  /** The port it connected on, when it did. */
  port?: number;
  portMode: "auto" | "fixed";
  /** The fixed port as the page would save it. */
  fixedPort: number;
  /** This extension's version, which Gullet's has to match. */
  version: string;
}

/** The args after `bunx`, with the port when it is fixed. */
export function gulletArgs(portMode: "auto" | "fixed", fixedPort: number): string[] {
  return portMode === "fixed" ? [GULLET_PACKAGE, "--port", String(fixedPort)] : [GULLET_PACKAGE];
}

export function gulletLaunchCommand(portMode: "auto" | "fixed", fixedPort: number): string {
  return [GULLET_COMMAND, ...gulletArgs(portMode, fixedPort)].join(" ");
}

/** One registration per agent, as Gullet's README gives them. */
export interface AgentSnippet {
  agent: string;
  /** Where the text goes, said in a few words. */
  where: string;
  text: string;
}

/** The plugin adds Gullet and `/digest` together, but cannot carry a port. */
export function agentSnippets(portMode: "auto" | "fixed", fixedPort: number): AgentSnippet[] {
  if (portMode === "auto") {
    const install = (cli: string, verb: string) =>
      `${cli} plugin marketplace add mlsimon734/tabglutton\n${cli} plugin ${verb} tabglutton@tabglutton`;
    return [
      {
        agent: "Claude Code",
        where: "Run once in a terminal.",
        text: install("claude", "install"),
      },
      { agent: "Codex", where: "Run once in a terminal.", text: install("codex", "add") },
    ];
  }
  const args = gulletArgs(portMode, fixedPort);
  return [
    {
      agent: "Claude Code",
      where: "Run once in a terminal.",
      text: `claude mcp add --scope user tabglutton -- ${GULLET_COMMAND} ${args.join(" ")}`,
    },
    {
      agent: "Codex",
      where: "Add to ~/.codex/config.toml.",
      text: [
        "[mcp_servers.tabglutton]",
        `command = "${GULLET_COMMAND}"`,
        `args = [${args.map((a) => JSON.stringify(a)).join(", ")}]`,
        "startup_timeout_sec = 30",
        "tool_timeout_sec = 240",
      ].join("\n"),
    },
  ];
}

export function bridgeStatusLine(status: BridgeStatus, ctx: StatusContext): StatusLine {
  const launch = gulletLaunchCommand(ctx.portMode, ctx.fixedPort);
  switch (status) {
    // Switched on a moment ago, before the background has said so.
    case "disabled":
      return ctx.enabled
        ? { tone: "wait", pieces: ["Looking for Gullet…"] }
        : { tone: "off", pieces: ["Off."] };
    case "connecting":
      return { tone: "wait", pieces: ["Connecting to Gullet…"] };
    case "connected":
      return {
        tone: "live",
        pieces: [ctx.port === undefined ? "Connected." : `Connected on port ${ctx.port}.`],
      };
    case "idle":
      return ctx.portMode === "fixed"
        ? {
            tone: "wait",
            pieces: [
              `Nothing is answering on port ${ctx.fixedPort}. Start Gullet with `,
              { code: launch },
              ", or switch the port back to Automatic.",
            ],
          }
        : {
            tone: "wait",
            pieces: [
              "No Gullet found. Start an agent session that has it (step 3), or run ",
              { code: launch },
              " in a terminal.",
            ],
          };
    // Only a fixed port can collide: Automatic steps past a taken one.
    case "port-conflict":
      return {
        tone: "fault",
        pieces: [
          `Port ${ctx.fixedPort} is in use by another program. Pick another port, or switch to Automatic.`,
        ],
      };
    // The two halves are on different releases, and mixed wire protocols are
    // refused rather than allowed to half-work. A running background Gullet
    // survives the update, which is why the second sentence exists.
    case "incompatible-sidecar":
      return {
        tone: "fault",
        pieces: [
          `Gullet is a different version. Update it to ${ctx.version} and restart your agent; if this stays, stop the old one with `,
          { code: 'pkill -f "gullet.*--detached-hub"' },
          ".",
        ],
      };
    // Chrome only: the loopback grant was refused or later revoked. Switching
    // the bridge off and on is what asks for it again.
    case "needs-access":
      return {
        tone: "fault",
        pieces: [
          "Tabglutton needs your permission to reach Gullet. Switch the bridge off and on to allow it.",
        ],
      };
  }
}
