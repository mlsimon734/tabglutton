// Wires the two halves together: MCP on stdio facing the agent, WebSocket hub
// on loopback facing the browsers.

import { errorMessage } from "../../src/bridge-protocol.js";
import { Supervisor } from "./backend.js";
import { ConfigError, configDirectory, loadConfig, USAGE } from "./config.js";
import { detachedHubLogPath, runDetachedHub } from "./detached.js";
import { serveStdio } from "./mcp.js";
import { createClipVerifier } from "./clip-verify.js";
import { createDigestMirror } from "./digest-mirror.js";
import { createLineServer } from "./digest-lines.js";
import { createDigestRouter } from "./digest-routes.js";
import { createObsidianVaultLookup, createObsidianVaultPathLookup } from "./obsidian-vaults.js";
import { createSaveServices } from "./save-services.js";
import {
  createToolCaller,
  GULLET_INSTRUCTIONS,
  GULLET_TOOLS,
  type McpClientInfo,
} from "./tools.js";
import { GULLET_VERSION } from "./version.js";

export async function main(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.error(USAGE);
    return 0;
  }

  let config;
  try {
    config = await loadConfig(argv, env);
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : String(err));
    return 1;
  }

  const vaultPaths = createObsidianVaultPathLookup();
  // Read again for each approval: a detached hub outlives the config it started
  // with by hours, and a routes folder changed since is where the user looks.
  const serveBrowser = createLineServer(
    async () => (await loadConfig(["--detached-hub"], env)).routes,
    vaultPaths,
    createSaveServices({ configDir: configDirectory(env) }),
  );

  // The detached hub is a different program wearing the same binary: no MCP
  // server, no stdio contract, no agent. It reads its token from stdin (argv is
  // world-readable and this token is the whole of the bridge's authentication)
  // and then does nothing but serve the browser until it is no longer wanted.
  if (config.detachedHub) {
    const token = (await Bun.stdin.text()).trim();
    if (!token) {
      console.error("[gullet] a detached hub needs its token on stdin.");
      return 1;
    }
    return runDetachedHub({
      token,
      version: GULLET_VERSION,
      serveBrowser,
      ...(config.portMode === "fixed" ? { port: config.port } : {}),
    });
  }

  // Misconfiguration is not fatal. The MCP server starts regardless so that tool
  // calls can explain the fix and the agent can relay it; exiting instead kills
  // the session before `initialize`, and every client reports that the same
  // unhelpful way — "connection closed".
  const backend = new Supervisor({
    ...(config.portMode === "fixed" ? { port: config.port } : {}),
    token: config.token,
    resolveToken: config.resolveToken,
    detach: config.detach,
    hubLogPath: detachedHubLogPath(env),
    serveBrowser,
  });

  // Losing the port is no longer a failure. Whoever binds it serves the browser
  // and everyone else attaches to them, because nothing guarantees one Gullet
  // per agent session — Codex spawns two for one session, so a design where the
  // loser dies strands a client behind its own sibling.
  try {
    await backend.start();
  } catch (err) {
    // Neither fatal nor final. The election carries on underneath, so this is
    // logged and then left to `backend.fault()`, which the tool caller re-reads
    // per call — a port freed up mid-session starts working without a restart.
    // Waiting here instead is the trap: `serveStdio` is below, so an election
    // that never settles would hang `initialize` itself, and a client reports
    // that as "connection closed" with nothing else to go on.
    console.error(`[gullet] ${errorMessage(err)}`);
  }

  const shutdown = (): void => {
    backend.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const knownObsidianVaults = createObsidianVaultLookup();
  const verifyClip = createClipVerifier(vaultPaths);
  const mirrorDigest = createDigestMirror(config.digestMirror, vaultPaths);
  const routeDigest = createDigestRouter(config.routes, vaultPaths);
  let clientInfo: McpClientInfo | null = null;

  await serveStdio({
    // What the agent sees, and what namespaces its tools. Users know this thing
    // as Tabglutton; "gullet" is the internal name for the sidecar half only.
    name: "tabglutton",
    version: GULLET_VERSION,
    instructions: GULLET_INSTRUCTIONS,
    tools: GULLET_TOOLS,
    onClientInfo: (info) => {
      clientInfo = info;
    },
    call: createToolCaller({
      // The first-call wait lives inside the backend, identically for both roles.
      connections: () => backend.connections(),
      request: (connectionId, method, params) => backend.request(connectionId, method, params),
      // A port we never bound is the more proximate problem, and fixing the
      // token would not make this process serve anything either way.
      startupError: () => backend.fault(),
      knownObsidianVaults,
      verifyClip,
      rivalHubs: () => backend.rivalHubs(),
      clientInfo: () => clientInfo,
      mirrorDigest,
      routeDigest,
      trackerNote: config.routes.tracker,
    }),
  });

  // stdin closed: the agent harness has gone away, so the socket should too. If
  // this process was the hub, dropping it is what tells the attached peers to
  // re-elect one of themselves.
  backend.stop();
  return 0;
}
