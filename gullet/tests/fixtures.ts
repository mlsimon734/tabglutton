// Fixtures shared by the sidecar tests. Kept in one place so a change to
// ConnectionSummary or the handshake lands once rather than in every test file.

import {
  BRIDGE_PROTO,
  deriveProof,
  randomNonce,
  type ProofRole,
} from "../../src/bridge-protocol.js";
import { Hub } from "../src/hub.js";
import type { ConnectionSummary } from "../src/select.js";

export const EXT_VERSION = "0.1.2.1";

export const zen: ConnectionSummary = {
  connectionId: "conn-1",
  browser: "firefox",
  label: "Zen",
  extVersion: EXT_VERSION,
};

export const chrome: ConnectionSummary = {
  connectionId: "conn-2",
  browser: "chrome",
  label: "Chrome",
  extVersion: EXT_VERSION,
};

/** An ephemeral port that is free right now, by binding and releasing one. */
export function freePort(): number {
  const probe = new Hub({ port: 0, token: "free-port" });
  probe.listen();
  const port = probe.port;
  probe.stop();
  return port;
}

/** Complete a hub's handshake, then answer every request with `answer`. */
export function dial(
  port: number,
  token: string,
  hello: { role: ProofRole; label?: string; gullet?: string | undefined },
  answer?: unknown,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, {
      headers: { Origin: "moz-extension://test" },
    });
    ws.addEventListener("message", async (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === "challenge") {
        ws.send(
          JSON.stringify({
            type: "hello",
            proto: BRIDGE_PROTO,
            browser: "firefox",
            extVersion: "test",
            label: hello.role,
            ...hello,
            nonce: randomNonce(),
            proof: await deriveProof(token, msg.nonce, hello.role, port),
          }),
        );
      } else if (msg.type === "hello-ack") {
        resolve(ws);
      } else if (msg.type === "hello-error") {
        reject(new Error(msg.error.message));
      } else if (msg.type === "request") {
        ws.send(JSON.stringify({ type: "response", id: msg.id, result: answer }));
      }
    });
    ws.addEventListener("error", reject);
  });
}
