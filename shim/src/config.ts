import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export function fail(message: string): never {
  console.error(`[evtura-mcp-shim] ${message}`);
  process.exit(1);
}

export interface ProfileConfig {
  url: string;
  apiKey: string;
  insecureSkipVerify: boolean;
  caCertPath?: string;
  timeoutMs: number;
}

export interface RawProfile {
  url?: string;
  apiKey?: string;
  /**
   * Path to a file holding the API key, as an alternative to an inline
   * "apiKey". Config-file only — see readApiKeyFile().
   */
  apiKeyFile?: string;
  insecureSkipVerify?: boolean;
  caCertPath?: string;
  timeoutMs?: number;
  /**
   * Display colour for this profile, "#RGB" or "#RRGGBB". Config-file only
   * and never sent upstream: the shim reports it with the active profile's
   * name (switch_profile's description and answers, reload_config's answer)
   * so a client can show which profile is in use, e.g. the
   * evtura-profile-badge mod.
   */
  color?: string;
}

const COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return /^(1|true|yes)$/i.test(value);
}

/**
 * Reads an env var, treating both "" and an unresolved "${...}" template
 * as unset. Some MCP clients (observed with Claude Code's plugin loader)
 * flag a var with no ":-" default in .mcp.json as "required" and, if it's
 * actually unset, pass the literal template text through to the child
 * process instead of an empty string — without this guard that garbage
 * string would be treated as a real value (e.g. `new URL("${EVTURA_MCP_URL}")`
 * throwing) instead of correctly falling back to the config file.
 */
function envVar(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  if (/^\$\{.*\}$/.test(value)) return undefined;
  return value;
}

function envOverrides(): RawProfile {
  const overrides: RawProfile = {};
  const url = envVar("EVTURA_MCP_URL");
  if (url) overrides.url = url;
  const apiKey = envVar("EVTURA_API_KEY");
  if (apiKey) overrides.apiKey = apiKey;
  const insecureSkipVerify = envVar("EVTURA_INSECURE_SKIP_VERIFY");
  if (insecureSkipVerify !== undefined) {
    overrides.insecureSkipVerify = parseBool(insecureSkipVerify, false);
  }
  const caCertPath = envVar("EVTURA_CA_CERT_PATH");
  if (caCertPath) overrides.caCertPath = caCertPath;
  const timeoutMs = envVar("EVTURA_TIMEOUT_MS");
  if (timeoutMs) {
    const n = Number(timeoutMs);
    if (Number.isNaN(n) || n <= 0) fail(`EVTURA_TIMEOUT_MS must be a positive number, got ${timeoutMs}`);
    overrides.timeoutMs = n;
  }
  return overrides;
}

/**
 * Which config file is in use: EVTURA_CONFIG_FILE if set (an error if that
 * file is missing), else ~/.evtura/claude/plugin/config.json.
 */
export function configFilePath(): string {
  return envVar("EVTURA_CONFIG_FILE") ?? defaultConfigPath();
}

/**
 * Resolves a path written in the config file: a leading "~/" is the home
 * directory, and a relative path is relative to the config file's own
 * directory (not the shim's working directory, which depends on how the
 * MCP client launched it).
 */
function resolveConfigPath(path: string): string {
  if (path === "~" || path.startsWith("~/")) return join(homedir(), path.slice(1));
  if (!isAbsolute(path)) return resolve(dirname(configFilePath()), path);
  return path;
}

function defaultConfigPath(): string {
  return join(homedir(), ".evtura", "claude", "plugin", "config.json");
}

const EXAMPLE_SHAPE = `{"profiles": [{"name": "dev", "url": "...", "apiKey": "..."}]}`;

export interface ParsedConfigFile {
  profiles: Record<string, RawProfile>;
  /** Top-level "defaultProfile" field, if present — opt-in; see loadConfig()'s selection rules. */
  defaultProfile?: string;
}

/**
 * Reads and parses the config file, throwing a plain Error on any problem.
 * Used both at startup (wrapped by loadProfilesFile below, which turns a
 * throw into a fatal fail()) and at runtime by the reload_config tool
 * (which must NOT crash the process on a bad edit mid-session — it just
 * reports the error back as a tool result and leaves the previous
 * in-memory profiles untouched).
 *
 * On-disk shape is a "profiles" array of self-describing objects (each
 * carrying its own "name"), e.g. {"profiles": [{"name": "dev", "url": ...}]}
 * — chosen so the file is readable without already knowing the schema
 * (an earlier version used a bare {"dev": {...}} map, whose keys weren't
 * labeled). This function is the ONLY place that shape matters: everything
 * downstream (mergeProfile, loadConfig, index.ts's switch/reload logic)
 * still works with the same in-memory Record<string, RawProfile> (name ->
 * fields) this function has always returned.
 */
export function readProfilesFileOrThrow(): ParsedConfigFile {
  const explicitPath = envVar("EVTURA_CONFIG_FILE");
  const path = configFilePath();

  if (!existsSync(path)) {
    if (explicitPath) throw new Error(`EVTURA_CONFIG_FILE is set to "${path}" but that file does not exist`);
    return { profiles: {} };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`failed to parse config file "${path}": ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`config file "${path}" must be a JSON object with a top-level "profiles" array, e.g. ${EXAMPLE_SHAPE}`);
  }

  const rawObj = raw as Record<string, unknown>;
  const defaultProfileValue = rawObj.defaultProfile;
  if (defaultProfileValue !== undefined && typeof defaultProfileValue !== "string") {
    throw new Error(`config file "${path}": "defaultProfile" must be a string`);
  }
  const defaultProfile = defaultProfileValue as string | undefined;

  const profilesValue = rawObj.profiles;
  if (profilesValue === undefined) {
    // No "profiles" key at all — treat as zero profiles, same as a
    // missing/empty file, rather than forcing every fresh file to
    // explicitly write out "profiles": [].
    return { profiles: {}, defaultProfile };
  }
  if (!Array.isArray(profilesValue)) {
    throw new Error(`config file "${path}": "profiles" must be an array, e.g. ${EXAMPLE_SHAPE}`);
  }

  const profiles: Record<string, RawProfile> = {};
  profilesValue.forEach((entry, i) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`config file "${path}": profiles[${i}] must be an object, e.g. {"name": "dev", "url": "...", "apiKey": "..."}`);
    }
    const { name, ...fields } = entry as Record<string, unknown> & { name?: unknown };
    if (typeof name !== "string" || !name) {
      throw new Error(`config file "${path}": profiles[${i}] is missing a "name" field`);
    }
    if (Object.prototype.hasOwnProperty.call(profiles, name)) {
      throw new Error(`config file "${path}": duplicate profile name "${name}"`);
    }
    if (fields.color !== undefined && (typeof fields.color !== "string" || !COLOR_PATTERN.test(fields.color))) {
      throw new Error(`config file "${path}": profile "${name}": "color" must be a hex colour like "#d97757" or "#f80"`);
    }
    profiles[name] = fields as RawProfile;
  });
  return { profiles, defaultProfile };
}

function loadProfilesFile(): ParsedConfigFile {
  try {
    return readProfilesFileOrThrow();
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Reads a profile's API key from the file "apiKeyFile" points at (see
 * resolveConfigPath for how the path is read). Surrounding whitespace is
 * trimmed, so a trailing newline is fine. Never includes the file's
 * contents in an error.
 */
function readApiKeyFile(name: string, keyFile: string): string {
  const path = resolveConfigPath(keyFile);

  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException)?.code ?? (err instanceof Error ? err.message : String(err));
    throw new Error(`profile "${name}": could not read apiKeyFile "${path}" (${reason})`);
  }
  const key = contents.trim();
  if (!key) throw new Error(`profile "${name}": apiKeyFile "${path}" is empty`);
  if (/\s/.test(key)) throw new Error(`profile "${name}": apiKeyFile "${path}" must contain only the API key`);
  return key;
}

/**
 * Throws a plain Error on a bad profile, so a failed switch_profile is
 * reported as a tool result instead of ending the process; loadConfig()
 * turns the same throw into a fatal fail() at startup.
 *
 * The key file is read here rather than when the config file is parsed,
 * so it is re-read on every switch_profile and a rotated key is picked
 * up without a restart.
 */
function mergeProfile(name: string, raw: RawProfile | undefined, overrides: RawProfile): ProfileConfig {
  const merged = { ...(raw ?? {}), ...overrides };
  if (!merged.url) throw new Error(`profile "${name}" is missing "url" (and EVTURA_MCP_URL is not set)`);

  if (raw?.apiKeyFile !== undefined && (typeof raw.apiKeyFile !== "string" || !raw.apiKeyFile)) {
    throw new Error(`profile "${name}": "apiKeyFile" must be a non-empty string`);
  }
  if (raw?.apiKey && raw.apiKeyFile) {
    throw new Error(`profile "${name}" sets both "apiKey" and "apiKeyFile" — use one`);
  }
  // EVTURA_API_KEY still wins over either, and then the file isn't read.
  const apiKey = overrides.apiKey ?? raw?.apiKey ?? (raw?.apiKeyFile ? readApiKeyFile(name, raw.apiKeyFile) : undefined);
  if (!apiKey) {
    throw new Error(`profile "${name}" is missing "apiKey" or "apiKeyFile" (and EVTURA_API_KEY is not set)`);
  }
  return {
    url: merged.url,
    apiKey,
    insecureSkipVerify: merged.insecureSkipVerify ?? false,
    // EVTURA_CA_CERT_PATH is used as given; a path from the config file is
    // resolved like apiKeyFile.
    caCertPath: overrides.caCertPath ?? (raw?.caCertPath ? resolveConfigPath(raw.caCertPath) : undefined),
    timeoutMs: merged.timeoutMs ?? 30000,
  };
}

export interface LoadedConfig {
  profiles: Record<string, RawProfile>;
  profileNames: string[];
  overrides: RawProfile;
  /** undefined: no profile is active until switch_profile picks one. */
  initialProfileName: string | undefined;
  initial: ProfileConfig | undefined;
}

/** Synthetic profile name used when there's no config file at all — pure env-var mode, same as before this feature existed. */
export const ENV_ONLY_PROFILE = "(env)";

/**
 * Which profile is active at startup:
 * - "defaultProfile" in the file: that profile (an error if it isn't there).
 *   Opt-in, for anyone who wants to start connected.
 * - profiles but no "defaultProfile": none. The shim connects as nobody
 *   until switch_profile picks one, so a session never starts as whichever
 *   profile happens to be first (often Amber).
 * - no profiles (no config file): env-only mode, the EVTURA_* env vars as
 *   the one connection — the user chose those credentials.
 */
export function loadConfig(): LoadedConfig {
  const { profiles, defaultProfile } = loadProfilesFile();
  const profileNames = Object.keys(profiles);
  const overrides = envOverrides();

  let initialProfileName: string | undefined;
  if (defaultProfile !== undefined) {
    if (!profiles[defaultProfile]) {
      fail(
        `defaultProfile is set to "${defaultProfile}" but that profile is not in the config file. Available: ${
          profileNames.join(", ") || "(none — no profiles defined)"
        }`
      );
    }
    initialProfileName = defaultProfile;
  } else if (profileNames.length === 0) {
    initialProfileName = ENV_ONLY_PROFILE;
  }

  if (initialProfileName === undefined) {
    return { profiles, profileNames, overrides, initialProfileName, initial: undefined };
  }

  let initial: ProfileConfig;
  try {
    initial = mergeProfile(initialProfileName, profiles[initialProfileName], overrides);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }

  return { profiles, profileNames, overrides, initialProfileName, initial };
}

export function resolveProfile(name: string, profiles: Record<string, RawProfile>, overrides: RawProfile): ProfileConfig {
  return mergeProfile(name, profiles[name], overrides);
}
