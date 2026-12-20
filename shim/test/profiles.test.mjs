/**
 * Black-box tests of the built shim's profile selection: each test spawns
 * dist/evtura-mcp-shim.cjs as an MCP client would, against a fake Evtura
 * MCP server whose one tool, whoami, answers with the API key it was
 * called with. Run with `npm test` (after `npm run build`).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const SHIM = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "evtura-mcp-shim.cjs");

let http;
let url;
let dir;
/** Bearer tokens of every request the fake server received. */
const seen = [];

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "evtura-shim-test-"));
  http = createServer(async (req, res) => {
    const key = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    seen.push(key);
    const server = new McpServer({ name: "fake-evtura", version: "0.0.0" });
    server.tool("whoami", "Says which API key called it.", async () => ({ content: [{ type: "text", text: `key=${key}` }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${http.address().port}/mcp`;
});

after(() => {
  http.close();
  rmSync(dir, { recursive: true, force: true });
});

const PROFILES = () => [
  { name: "Amber", url, apiKey: "admin-key", color: "#d97757" },
  { name: "Sam", url, apiKey: "sam-key" },
  { name: "Izzy", url, apiKey: "izzy-key", color: "#f5d90a" },
];

function writeConfig(name, config) {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(config));
  return path;
}

/** The shim's environment: only what a test names, and a HOME with no default config file. */
function shimEnv(extra) {
  return { PATH: process.env.PATH, HOME: dir, ...extra };
}

async function connect(env) {
  const client = new Client({ name: "shim-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SHIM], env: shimEnv(env), stderr: "pipe" }));
  return client;
}

const text = (result) => result.content.map((c) => c.text).join("");
const names = async (client) => (await client.listTools()).tools.map((t) => t.name).sort();
const switchDescription = async (client) => (await client.listTools()).tools.find((t) => t.name === "switch_profile")?.description;

test("no defaultProfile: no profile, Evtura tools refuse with the choices, nothing reaches Evtura", async () => {
  const before = seen.length;
  const client = await connect({ EVTURA_CONFIG_FILE: writeConfig("none.json", { profiles: PROFILES() }) });
  try {
    assert.deepEqual(await names(client), ["reload_config", "switch_profile"]);

    const description = await switchDescription(client);
    assert.match(description, /No profile selected/);
    assert.match(description, /Choose a profile: "Amber" \(#d97757\), "Sam", "Izzy" \(#f5d90a\)\./);
    assert.doesNotMatch(description, /Currently active/);

    const instructions = client.getInstructions();
    assert.match(instructions, /no Evtura profile was selected/);
    assert.match(instructions, /first reply/);
    assert.match(instructions, /"Use Evtura as Sam"/);

    const refused = await client.callTool({ name: "whoami", arguments: {} });
    assert.equal(refused.isError, true);
    assert.match(text(refused), /"whoami" did not run\. No profile selected/);
    assert.match(text(refused), /"Amber" \(#d97757\)/);
    assert.match(text(refused), /call switch_profile with its name, e\.g\. when the user says "Use Evtura as Sam"/);

    assert.deepEqual((await client.listPrompts()).prompts, []);
    assert.deepEqual((await client.listResources()).resources, []);
    await assert.rejects(client.readResource({ uri: "evtura://x" }), /No profile selected/);

    const reloaded = await client.callTool({ name: "reload_config", arguments: {} });
    assert.equal(reloaded.isError, false);
    assert.match(text(reloaded), /no changes\)\. No profile selected/);

    assert.equal(seen.length, before, "the shim must not connect upstream with no profile");
  } finally {
    await client.close();
  }
});

test("a single profile with no defaultProfile is not picked either", async () => {
  const client = await connect({ EVTURA_CONFIG_FILE: writeConfig("one.json", { profiles: [PROFILES()[1]] }) });
  try {
    assert.deepEqual(await names(client), ["reload_config", "switch_profile"]);
    const refused = await client.callTool({ name: "whoami", arguments: {} });
    assert.equal(refused.isError, true);
  } finally {
    await client.close();
  }
});

test("switch_profile picks a profile, then tools run as that user", async () => {
  const client = await connect({ EVTURA_CONFIG_FILE: writeConfig("switch.json", { profiles: PROFILES() }) });
  try {
    const unknown = await client.callTool({ name: "switch_profile", arguments: { profile: "nobody" } });
    assert.equal(unknown.isError, true);
    assert.match(text(unknown), /Unknown profile "nobody"/);

    const switched = await client.callTool({ name: "switch_profile", arguments: { profile: "Sam" } });
    assert.equal(switched.isError, false);
    assert.match(text(switched), /^Switched to profile "Sam"/);

    assert.deepEqual(await names(client), ["reload_config", "switch_profile", "whoami"]);
    assert.match(await switchDescription(client), /Currently active: "Sam"\./);
    assert.equal(text(await client.callTool({ name: "whoami", arguments: {} })), "key=sam-key");

    const again = await client.callTool({ name: "switch_profile", arguments: { profile: "Izzy" } });
    assert.match(text(again), /Switched to profile "Izzy" .*Color: "#f5d90a"\./);
    assert.equal(text(await client.callTool({ name: "whoami", arguments: {} })), "key=izzy-key");
  } finally {
    await client.close();
  }
});

test("reload_config keeps the active profile, and drops back to none when it leaves the file", async () => {
  const path = writeConfig("reload.json", { profiles: PROFILES() });
  const client = await connect({ EVTURA_CONFIG_FILE: path });
  try {
    await client.callTool({ name: "switch_profile", arguments: { profile: "Sam" } });

    writeFileSync(path, JSON.stringify({ profiles: PROFILES().filter((p) => p.name !== "Izzy") }));
    const kept = await client.callTool({ name: "reload_config", arguments: {} });
    assert.match(text(kept), /removed: Izzy\)\. Active profile: "Sam"\./);
    assert.equal(text(await client.callTool({ name: "whoami", arguments: {} })), "key=sam-key");

    writeFileSync(path, JSON.stringify({ profiles: PROFILES().filter((p) => p.name !== "Sam") }));
    const dropped = await client.callTool({ name: "reload_config", arguments: {} });
    assert.match(text(dropped), /The active profile "Sam" was removed from the file, so the shim disconnected\. No profile selected/);
    assert.doesNotMatch(text(dropped), /Active profile:/);

    assert.deepEqual(await names(client), ["reload_config", "switch_profile"]);
    const refused = await client.callTool({ name: "whoami", arguments: {} });
    assert.equal(refused.isError, true);
    assert.match(text(refused), /No profile selected/);
  } finally {
    await client.close();
  }
});

test("an explicit defaultProfile is still selected at startup", async () => {
  const client = await connect({
    EVTURA_CONFIG_FILE: writeConfig("default.json", { defaultProfile: "Izzy", profiles: PROFILES() }),
  });
  try {
    assert.match(await switchDescription(client), /Currently active: "Izzy"\. Color: "#f5d90a"\./);
    assert.equal(text(await client.callTool({ name: "whoami", arguments: {} })), "key=izzy-key");
  } finally {
    await client.close();
  }
});

test("an unknown defaultProfile still fails at startup", () => {
  const run = spawnSync(process.execPath, [SHIM], {
    env: shimEnv({ EVTURA_CONFIG_FILE: writeConfig("unknown.json", { defaultProfile: "ghost", profiles: PROFILES() }) }),
    input: "",
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /defaultProfile is set to "ghost" but that profile is not in the config file/);
});

test("env-only mode (no config file, EVTURA_* set) connects as before", async () => {
  const client = await connect({ EVTURA_MCP_URL: url, EVTURA_API_KEY: "env-key" });
  try {
    assert.deepEqual(await names(client), ["reload_config", "whoami"]);
    assert.equal(text(await client.callTool({ name: "whoami", arguments: {} })), "key=env-key");
  } finally {
    await client.close();
  }
});
