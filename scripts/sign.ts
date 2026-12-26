#!/usr/bin/env bun
import { buildAndSignUnlisted, loadSigningEnv } from "./sign-env.js";

loadSigningEnv();

buildAndSignUnlisted();
