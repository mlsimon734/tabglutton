#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// Gullet — the pipe tab content passes through on its way to an agent.
// Entry point referenced from agent MCP configs; see gullet/README.md.
//
// The flags above are a security boundary. Gullet starts in whatever project the
// agent is working in, and without them Bun loads that project's `.env` and
// `bunfig.toml` before any of this runs. docs/ENGINEERING.md §Gullet token precedence.

import { main } from "./src/main.js";

process.exit(await main(Bun.argv.slice(2), Bun.env));
