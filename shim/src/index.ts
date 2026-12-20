#!/usr/bin/env node
/**
 * Local stdio MCP server that proxies JSON-RPC messages between Claude
 * (over stdio) and Evtura's remote Streamable HTTP MCP endpoint, applying
 * per-connector TLS/timeout settings Claude's native http/sse connector
 * config has no field for, and optionally reading multiple named
 * environments from a JSON config file (see config.ts).
 *
 * This shim always injects one extra tool, `reload_config`, into
 * tools/list responses (re-reading the config file without a restart), and
 * additionally injects `switch_profile` whenever 2+ profiles are
 * currently loaded or no profile is active (checked live — reload_config
 * can change this at runtime, so switch_profile can appear/disappear
 * across a session). Both are intercepted locally in tools/call, never
 * forwarded upstream.
 *
 * With a config file and no "defaultProfile", no profile is active at
 * startup (see loadConfig). Until switch_profile picks one there is no
 * upstream connection at all: the shim answers initialize and the list
 * requests itself (listing only its own tools), and refuses every other
 * tool call or request with the profiles to choose from. Once a profile is
 * picked it connects, and list_changed notifications make the client fetch
 * Evtura's own tools.
 *
 * When forwarding a request upstream fails, the shim answers it with a
 * JSON-RPC error carrying the upstream failure (see upstreamFailure).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  isJSONRPCRequest,
  isJSONRPCResponse,
  isJSONRPCErrorResponse,
  type JSONRPCMessage,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { configFilePath, fail, loadConfig, readProfilesFileOrThrow, resolveProfile, type ProfileConfig, type RawProfile } from "./config.js";
import { buildFetch } from "./fetch.js";

const SWITCH_TOOL_NAME = "switch_profile";
const RELOAD_TOOL_NAME = "reload_config";

const LIST_CHANGED = [
  "notifications/tools/list_changed",
  "notifications/prompts/list_changed",
  "notifications/resources/list_changed",
];

function createUpstreamTransport(cfg: ProfileConfig): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(new URL(cfg.url), {
    requestInit: { headers: { Authorization: `Bearer ${cfg.apiKey}` } },
    fetch: buildFetch(cfg),
  });
}

function isToolsListResult(message: JSONRPCMessage): message is JSONRPCMessage & { result: { tools: Tool[] } } {
  return isJSONRPCResponse(message) && Array.isArray((message as any).result?.tools);
}

function isToolCall(message: JSONRPCMessage, toolName: string): message is JSONRPCMessage & {
  id: string | number;
  params: { name: string; arguments?: Record<string, unknown> };
} {
  return (
    isJSONRPCRequest(message) &&
    (message as any).method === "tools/call" &&
    (message as any).params?.name === toolName
  );
}

function toolCallResult(id: string | number, text: string, isError = false): JSONRPCMessage {
  return {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text }], isError },
  } as JSONRPCMessage;
}

function rpcResult(id: string | number, result: Record<string, unknown>): JSONRPCMessage {
  return { jsonrpc: "2.0", id, result } as JSONRPCMessage;
}

/** JSON-RPC error for a request the upstream never answered. */
function upstreamFailure(id: string | number, profileName: string, err: unknown): JSONRPCMessage {
  const detail = err instanceof Error ? err.message : String(err);
  // The SDK's HTTP errors carry the status as a numeric `code`.
  const status = typeof (err as any)?.code === "number" ? (err as any).code : undefined;
  const what = status ? `answered HTTP ${status}` : "could not be reached";
  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32000,
      message: `Evtura MCP server for profile "${profileName}" ${what}: ${detail}`,
      ...(status ? { data: { httpStatus: status } } : {}),
    },
  } as JSONRPCMessage;
}

async function main() {
  let { profiles, profileNames, overrides, initialProfileName, initial } = loadConfig();

  /** undefined: no profile is selected, and there is no upstream connection. */
  let activeProfileName: string | undefined = initialProfileName;
  let activeUpstream: StreamableHTTPClientTransport | undefined = initial ? createUpstreamTransport(initial) : undefined;

  const downstream = new StdioServerTransport();
  let savedInitializeRequest: JSONRPCMessage | undefined;

  function reloadTool(): Tool {
    return {
      name: RELOAD_TOOL_NAME,
      description: `Re-read the Evtura shim's config file (${configFilePath()}) from disk, picking up added/removed/edited environments without restarting Claude. Does not change which environment is currently active — use ${SWITCH_TOOL_NAME} for that.`,
      inputSchema: { type: "object", properties: {} },
    };
  }

  /**
   * ` Color: "#hex".` for a profile with a "color" in the config file, else "".
   * The same words in every place the active profile is reported, so a client
   * reads them one way.
   */
  function colorNote(name: string): string {
    const color = profiles[name]?.color;
    return color ? ` Color: "${color}".` : "";
  }

  /**
   * `Choose a profile: "Amber" (#d97757), "Sam".` — every profile's
   * name, quoted, with its colour when it has one. The same words wherever
   * the shim says no profile is selected; the evtura-profile-badge mod reads
   * them.
   */
  function choices(): string {
    if (profileNames.length === 0) {
      return `There are no profiles in ${configFilePath()}: add one, then call ${RELOAD_TOOL_NAME}.`;
    }
    const list = profileNames.map((n) => (profiles[n]?.color ? `"${n}" (${profiles[n].color})` : `"${n}"`));
    return `Choose a profile: ${list.join(", ")}.`;
  }

  /** A profile name for the "Use Evtura as ..." example: the first that isn't Amber, if any. */
  function exampleName(): string {
    return profileNames.find((n) => n !== "Amber") ?? profileNames[0] ?? "<profile>";
  }

  function noProfileText(): string {
    return `No profile selected — Evtura tools refuse until one is chosen. ${choices()} To pick one, call ${SWITCH_TOOL_NAME} with its name, e.g. when the user says "Use Evtura as ${exampleName()}".`;
  }

  function switchTool(): Tool {
    const state =
      activeProfileName === undefined
        ? noProfileText()
        : `Currently active: "${activeProfileName}".${colorNote(activeProfileName)} Available: ${profileNames.join(", ")}.`;
    return {
      name: SWITCH_TOOL_NAME,
      description: `Switch the Evtura MCP connection to a different configured environment. ${state}`,
      inputSchema: {
        type: "object",
        properties: {
          profile: {
            type: "string",
            ...(profileNames.length ? { enum: profileNames } : {}),
            description: "Name of the environment/profile to switch to.",
          },
        },
        required: ["profile"],
      },
    };
  }

  /** The tools the shim adds to Evtura's own: switch_profile while there is a choice to make. */
  function shimTools(): Tool[] {
    const tools = [reloadTool()];
    if (profileNames.length >= 2 || activeProfileName === undefined) tools.push(switchTool());
    return tools;
  }

  function wireUpstream(transport: StreamableHTTPClientTransport) {
    transport.onmessage = (message: JSONRPCMessage) => {
      if (isToolsListResult(message)) {
        (message as any).result.tools = [...(message as any).result.tools, ...shimTools()];
      }
      downstream.send(message).catch((err) => console.error("[evtura-mcp-shim] downstream send failed:", err));
    };
    transport.onerror = (err) => console.error("[evtura-mcp-shim] upstream transport error:", err);
    // Only an unexpected close of the currently-active transport should take
    // the whole shim down — an intentional close of a superseded transport
    // (a switch_profile swap, or a reload that removed the active profile)
    // must not trigger this: see disconnect().
    transport.onclose = () => {
      console.error("[evtura-mcp-shim] upstream closed, shutting down");
      downstream.close().finally(() => process.exit(0));
    };
  }

  /** Closes a transport on purpose, without the "shutdown on close" handler wireUpstream attached. */
  function disconnect(transport: StreamableHTTPClientTransport) {
    transport.onclose = undefined;
    transport.onmessage = undefined;
    transport.onerror = undefined;
    transport.close().catch(() => {});
  }

  if (activeUpstream) wireUpstream(activeUpstream);

  async function waitForResponse(
    transport: StreamableHTTPClientTransport,
    id: unknown,
    timeoutMs: number
  ): Promise<JSONRPCMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for initialize response")), timeoutMs);
      transport.onmessage = (message: JSONRPCMessage) => {
        const isMatch = (isJSONRPCResponse(message) || isJSONRPCErrorResponse(message)) && (message as any).id === id;
        if (!isMatch) return;
        clearTimeout(timer);
        if (isJSONRPCErrorResponse(message)) {
          reject(new Error(`server returned error: ${JSON.stringify((message as any).error)}`));
        } else {
          resolve(message);
        }
      };
      transport.onerror = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  }

  async function handleSwitchProfile(request: JSONRPCMessage & { id: string | number; params: { arguments?: Record<string, unknown> } }) {
    const targetName = request.params.arguments?.profile;
    if (typeof targetName !== "string" || !profiles[targetName]) {
      const rest = activeProfileName === undefined ? ` ${noProfileText()}` : "";
      await downstream.send(
        toolCallResult(request.id, `Unknown profile "${targetName}". Available: ${profileNames.join(", ")}.${rest}`, true)
      );
      return;
    }
    if (targetName === activeProfileName) {
      await downstream.send(toolCallResult(request.id, `Already using profile "${targetName}".${colorNote(targetName)}`));
      return;
    }

    let candidate: StreamableHTTPClientTransport | undefined;
    let cfg: ProfileConfig;
    try {
      cfg = resolveProfile(targetName, profiles, overrides);
      candidate = createUpstreamTransport(cfg);
      await candidate.start();
      if (savedInitializeRequest && isJSONRPCRequest(savedInitializeRequest)) {
        await candidate.send(savedInitializeRequest);
        await waitForResponse(candidate, (savedInitializeRequest as any).id, cfg.timeoutMs);
        // The client sent its own "initialized" long ago, to the shim or the
        // previous upstream; this server has only now been initialized.
        await candidate.send({ jsonrpc: "2.0", method: "notifications/initialized" } as JSONRPCMessage);
      }
    } catch (err) {
      candidate?.close().catch(() => {});
      await downstream.send(
        toolCallResult(request.id, `Failed to switch to "${targetName}": ${err instanceof Error ? err.message : String(err)}`, true)
      );
      return;
    }

    const old = activeUpstream;
    wireUpstream(candidate);
    activeUpstream = candidate;
    activeProfileName = targetName;
    if (old) disconnect(old);

    await downstream.send(toolCallResult(request.id, `Switched to profile "${targetName}" (${cfg.url}).${colorNote(targetName)}`));
    for (const method of LIST_CHANGED) {
      downstream.send({ jsonrpc: "2.0", method } as JSONRPCMessage).catch(() => {});
    }
  }

  async function handleReloadConfig(request: JSONRPCMessage & { id: string | number }) {
    let newProfiles: Record<string, RawProfile>;
    try {
      ({ profiles: newProfiles } = readProfilesFileOrThrow());
    } catch (err) {
      await downstream.send(
        toolCallResult(request.id, `Failed to reload config: ${err instanceof Error ? err.message : String(err)}`, true)
      );
      return;
    }

    const oldNames = new Set(profileNames);
    const newNames = Object.keys(newProfiles);
    const added = newNames.filter((n) => !oldNames.has(n));
    const removed = profileNames.filter((n) => !newNames.includes(n));
    // A colour-only edit is no connection change, so it isn't "modified" here.
    const connectionFields = ({ color: _color, ...rest }: RawProfile = {}) => JSON.stringify(rest);
    const changed = newNames.filter(
      (n) => oldNames.has(n) && connectionFields(newProfiles[n]) !== connectionFields(profiles[n])
    );

    profiles = newProfiles;
    profileNames = newNames;

    const parts: string[] = [];
    if (added.length) parts.push(`added: ${added.join(", ")}`);
    if (removed.length) parts.push(`removed: ${removed.join(", ")}`);
    if (changed.length) parts.push(`modified: ${changed.join(", ")}`);
    const summary = parts.length ? parts.join("; ") : "no changes";

    // The active profile stays as it is. If it left the file, the session
    // goes back to no profile rather than picking another one.
    let state: string;
    if (activeProfileName !== undefined && removed.includes(activeProfileName)) {
      const gone = activeProfileName;
      if (activeUpstream) disconnect(activeUpstream);
      activeUpstream = undefined;
      activeProfileName = undefined;
      state = ` The active profile "${gone}" was removed from the file, so the shim disconnected. ${noProfileText()}`;
    } else if (activeProfileName === undefined) {
      state = ` ${noProfileText()}`;
    } else {
      const note = changed.includes(activeProfileName)
        ? ` Note: the currently active profile "${activeProfileName}" was modified — the live connection still uses its old values until you ${SWITCH_TOOL_NAME} to it again.`
        : "";
      // The file's colour for the active profile takes effect at once: it is
      // display only, so unlike the connection settings it needs no switch.
      state = `${note} Active profile: "${activeProfileName}".${colorNote(activeProfileName)}`;
    }

    await downstream.send(toolCallResult(request.id, `Reloaded ${configFilePath()} (${summary}).${state}`));
    for (const method of LIST_CHANGED) {
      downstream.send({ jsonrpc: "2.0", method } as JSONRPCMessage).catch(() => {});
    }
  }

  /** The server instructions sent at initialize while no profile is selected: Claude reads them before its first reply. */
  function noProfileInstructions(): string {
    return `Evtura MCP shim. When this session started no Evtura profile was selected, so the shim listed only ${SWITCH_TOOL_NAME} and ${RELOAD_TOOL_NAME}; Evtura's own tools appear once a profile is chosen. ${choices()} If ${SWITCH_TOOL_NAME}'s description still says no profile is selected, say so in your first reply: name the profiles and say the user can pick one by saying, for example, "Use Evtura as ${exampleName()}". Do not pick a profile yourself unless the user asks for one.`;
  }

  /** Answers a client message while no profile is selected: there is no upstream to forward it to. */
  async function answerWithoutProfile(message: JSONRPCMessage) {
    if (!isJSONRPCRequest(message)) return; // Notifications expect no answer.
    const { id, method, params } = message as any;
    switch (method) {
      case "initialize": {
        const requested = params?.protocolVersion;
        await downstream.send(
          rpcResult(id, {
            protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { listChanged: true } },
            serverInfo: { name: "evtura-mcp-shim", version: "1.0.0" },
            instructions: noProfileInstructions(),
          })
        );
        return;
      }
      case "ping":
      case "logging/setLevel":
        await downstream.send(rpcResult(id, {}));
        return;
      case "tools/list":
        await downstream.send(rpcResult(id, { tools: shimTools() }));
        return;
      case "prompts/list":
        await downstream.send(rpcResult(id, { prompts: [] }));
        return;
      case "resources/list":
        await downstream.send(rpcResult(id, { resources: [] }));
        return;
      case "resources/templates/list":
        await downstream.send(rpcResult(id, { resourceTemplates: [] }));
        return;
      case "tools/call":
        await downstream.send(toolCallResult(id, `"${params?.name}" did not run. ${noProfileText()}`, true));
        return;
      default:
        await downstream.send({ jsonrpc: "2.0", id, error: { code: -32000, message: noProfileText() } } as JSONRPCMessage);
    }
  }

  downstream.onmessage = (message: JSONRPCMessage) => {
    if (isJSONRPCRequest(message) && (message as any).method === "initialize" && !savedInitializeRequest) {
      savedInitializeRequest = message;
    }
    if (isToolCall(message, SWITCH_TOOL_NAME)) {
      handleSwitchProfile(message as any).catch((err) => console.error("[evtura-mcp-shim] switch_profile handler failed:", err));
      return;
    }
    if (isToolCall(message, RELOAD_TOOL_NAME)) {
      handleReloadConfig(message as any).catch((err) => console.error("[evtura-mcp-shim] reload_config handler failed:", err));
      return;
    }
    const upstream = activeUpstream;
    const profileName = activeProfileName;
    if (!upstream || profileName === undefined) {
      answerWithoutProfile(message).catch((err) => console.error("[evtura-mcp-shim] downstream send failed:", err));
      return;
    }
    upstream.send(message).catch((err) => {
      console.error("[evtura-mcp-shim] upstream send failed:", err);
      // A request that never reached the server (connection refused, TLS
      // failure) or was refused over HTTP (401 bad key, 503 Deployment not
      // activated) gets no JSON-RPC response from upstream. Answer it here,
      // so the client sees why instead of waiting for a timeout.
      // Notifications have no id and expect no answer.
      if (!isJSONRPCRequest(message)) return;
      downstream
        .send(upstreamFailure((message as any).id, profileName, err))
        .catch((sendErr) => console.error("[evtura-mcp-shim] downstream send failed:", sendErr));
    });
  };
  downstream.onerror = (err) => console.error("[evtura-mcp-shim] downstream transport error:", err);
  downstream.onclose = () => {
    (activeUpstream?.close() ?? Promise.resolve()).finally(() => process.exit(0));
  };

  await activeUpstream?.start();
  await downstream.start();
}

main().catch((err) => fail(`fatal error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`));
