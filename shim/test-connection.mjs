#!/usr/bin/env node
/**
 * Standalone connectivity check for the shim: spawns the built shim exactly
 * as `.mcp.json`/Claude would, using whatever EVTURA_* env vars are already
 * set in the calling shell, and confirms it can complete an MCP handshake
 * and list tools/prompts/resources against the real remote server. Doesn't
 * touch the shim's internals — this is a black-box check from the outside,
 * same as any real MCP client would see.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SHIM_DIR = dirname(fileURLToPath(import.meta.url));
const SHIM_BUNDLE = join(SHIM_DIR, "dist", "evtura-mcp-shim.cjs");

function fail(message) {
  console.error(`[test-connection] ${message}`);
  process.exit(1);
}

if (!existsSync(SHIM_BUNDLE)) fail(`${SHIM_BUNDLE} not found — run 'make shim' first`);

// Config can come from EVTURA_MCP_URL/EVTURA_API_KEY, a config file pointed
// to by EVTURA_CONFIG_FILE, or the default ~/.evtura/claude/plugin/config.json
// (which profile is active is controlled by the file's own "defaultProfile"
// field; with none, no profile is active and this script switches to the
// one EVTURA_TEST_PROFILE names) — the shim itself validates and reports a clear error over stderr if
// none of that resolves to a usable config, so this script doesn't
// duplicate that logic.
if (process.env.EVTURA_MCP_URL) {
  console.log(`[test-connection] target (env): ${process.env.EVTURA_MCP_URL}`);
  console.log(
    `[test-connection] TLS: ${
      process.env.EVTURA_CA_CERT_PATH
        ? `pinned CA (${process.env.EVTURA_CA_CERT_PATH})`
        : /^(1|true|yes)$/i.test(process.env.EVTURA_INSECURE_SKIP_VERIFY ?? "")
          ? "verification skipped"
          : "default (verify on)"
    }`
  );
} else {
  console.log(
    `[test-connection] target: config file (${
      process.env.EVTURA_CONFIG_FILE || "~/.evtura/claude/plugin/config.json"
    })`
  );
}

const transport = new StdioClientTransport({
  command: "node",
  args: [SHIM_BUNDLE],
  env: process.env,
  stderr: "inherit",
});

const client = new Client({ name: "evtura-shim-connection-test", version: "0.0.1" });

try {
  await client.connect(transport);
  console.log("[test-connection] MCP initialize handshake: OK");

  // With no "defaultProfile" the shim starts with no profile and talks to
  // no server until one is picked, so pick the one EVTURA_TEST_PROFILE names.
  const shimTools = await client.listTools();
  const sw = shimTools.tools.find((t) => t.name === "switch_profile");
  if (sw?.description?.includes("No profile selected")) {
    const profile = process.env.EVTURA_TEST_PROFILE;
    if (!profile) fail("the shim has no profile selected; set EVTURA_TEST_PROFILE=<name> to check a connection as that profile");
    const switched = await client.callTool({ name: "switch_profile", arguments: { profile } });
    const text = switched.content.map((c) => c.text).join("");
    if (switched.isError) fail(`switch_profile "${profile}" failed: ${text}`);
    console.log(`[test-connection] ${text}`);
  }

  const tools = await client.listTools();
  console.log(`[test-connection] tools/list: ${tools.tools.length} tools — ${tools.tools.map((t) => t.name).join(", ")}`);

  const prompts = await client.listPrompts().catch((err) => {
    console.log(`[test-connection] prompts/list: not available (${err.message ?? err})`);
    return null;
  });
  if (prompts) {
    console.log(`[test-connection] prompts/list: ${prompts.prompts.length} prompts`);
  }

  const resources = await client.listResources().catch((err) => {
    console.log(`[test-connection] resources/list: not available (${err.message ?? err})`);
    return null;
  });
  if (resources) {
    console.log(`[test-connection] resources/list: ${resources.resources.length} resources`);
  }

  console.log("[test-connection] SUCCESS — shim can reach and talk to the MCP server");
  await client.close();
  process.exit(0);
} catch (err) {
  console.error(`[test-connection] FAILED: ${err.message ?? err}`);
  process.exit(1);
}
