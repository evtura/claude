---
name: evtura-mcp-server
description: Helps create and edit the Evtura MCP shim's multi-environment config file at ~/.evtura/claude/plugin/config.json — the file that lets the shim (shim/dist/evtura-mcp-shim.cjs, the dev MCP server in this repo) hold several named environments (e.g. dev/staging/prod), each with its own URL, API key, and TLS settings, reload it live via the shim's reload_config tool, and switch between environments via switch_profile. Use when the user wants to add, edit, or remove an Evtura environment/profile, asks how multi-environment config or live reload/switching works, or wants help troubleshooting a config file the shim rejects.
---

# Managing Evtura environments

This skill is about *the dev MCP server's config* (the local stdio shim
under `shim/`, added to a project's `.mcp.json`), not about Evtura's own product API
(that's covered by the `evtura-overview` skill, or the individual
`evtura-<resource>` skills for hands-on REST work). It exists because the
shim can read structured, multi-environment config from a JSON file
instead of one fixed set of env vars, so several Evtura deployments
(different hosts, users, API keys) can be defined once and switched
between without restarting Claude every time.

## The config file

- **Default path**: `~/.evtura/claude/plugin/config.json`
- **Override**: set `EVTURA_CONFIG_FILE=/some/other/path.json` in the
  shim's environment (in `.mcp.json`'s `env` block, or the calling shell)
  to use a different file instead of the default.
- **Shape**: a JSON object with a top-level `"profiles"` array — each entry
  is a self-describing object carrying its own `"name"`, so the file is
  readable without already knowing the schema (an earlier version used a
  bare `{"dev": {...}}` map, whose keys weren't labeled — don't write that
  shape, the shim no longer accepts it). An optional, opt-in top-level
  `"defaultProfile"` names an entry to connect as on startup; without it
  the shim starts with **no profile** (see below):
  ```json
  {
    "defaultProfile": "prod",
    "profiles": [
      {
        "name": "dev",
        "url": "https://dev.evtura.example.com:20500/api/v1/mcp",
        "apiKey": "..."
      },
      {
        "name": "prod",
        "url": "https://prod.evtura.example.com:20500/api/v1/mcp",
        "apiKey": "...",
        "caCertPath": "/path/to/prod-ca.pem",
        "timeoutMs": 15000,
        "color": "#d9534f"
      }
    ]
  }
  ```

### Fields per profile entry

| Field | Required | Type | Default | Notes |
| --- | --- | --- | --- | --- |
| `name` | yes | string | — | Unique within the file — this is what `defaultProfile` and `switch_profile`'s `profile` argument refer to |
| `url` | yes | string | — | Complete MCP endpoint URL, e.g. `https://<host>:<port>/api/v1/mcp` |
| `apiKey` | one of `apiKey` / `apiKeyFile` | string | — | A key for a user with the `mcp-server-user` role |
| `apiKeyFile` | one of `apiKey` / `apiKeyFile` | string | — | Path to a file holding only the key (a trailing newline is fine). A leading `~/` is the home directory; a relative path is relative to the config file's directory. Setting both this and `apiKey` is an error. Read at startup and again on every `switch_profile`, so a rotated key needs no restart. |
| `insecureSkipVerify` | no | boolean | `false` | Skips TLS verification for this profile only. Prefer `caCertPath` if possible. |
| `caCertPath` | no | string | — | Path to a CA cert to trust for this profile, without disabling verification entirely. Resolved like `apiKeyFile` (`~/`, or relative to the config file's directory). |
| `timeoutMs` | no | number | `30000` | Upstream request timeout for this profile |
| `color` | no | string | — | Display colour for this profile, `"#RGB"` or `"#RRGGBB"` (anything else is an error). Never sent to Evtura: the shim adds `Color: "<hex>"` after the active profile's name in `switch_profile`'s description and answers and in `reload_config`'s answer, so a client can show which profile is in use. The repo's `evtura-profile-badge` mod colours its profile band and per-call labels with it. A colour-only edit takes effect on `reload_config`, with no switch needed. |

### Profile selection (which one is active on startup)

There is no env var for this — it's controlled entirely by the file, and
there is **no implicit default**:

1. If the top-level `"defaultProfile"` field is present, that profile is
   used — **error if no entry has that `name`** (fails loudly rather than
   silently picking something else). This is opt-in, for anyone who wants
   every session to start connected as that profile.
2. Else, **no profile is active** — not the first entry, and not the only
   one in a single-entry file. For safety the shim connects to Evtura as
   nobody until the user picks a profile with `switch_profile`.
3. With no config file (or one with no profiles), the shim runs in
   env-only mode as before: `EVTURA_MCP_URL`/`EVTURA_API_KEY` from its
   environment are the one connection, active at startup, since the user
   chose those credentials.

While no profile is active:
- `tools/list` holds only the shim's own `switch_profile` and
  `reload_config` (Evtura's tools appear once a profile is chosen, through
  a list-changed notification). Prompts and resources are empty.
- Any other tool call, or other request, is refused with an error saying
  no profile is selected, listing the profiles (name and colour, e.g.
  `Choose a profile: "Amber" (#d97757), "Sam".`) and how to pick one:
  `switch_profile` with a name — the user can say, e.g., "Use Evtura as
  Sam".
- `switch_profile`'s description says the same, in place of
  `Currently active: "<name>"`, and the shim's server instructions ask
  Claude to mention it in its first reply. Don't pick a profile on the
  user's behalf unless they ask for one.
- The `evtura-profile-badge` mod shows "Evtura: Choose a profile" with a
  tip (`say "Use Evtura as …" to pick one of`) and the profile names, as
  soon as the shim's tools connect, before any message. Once a profile is
  chosen the badge shows its name and colour.

### Env var overrides

The shim's code still supports overriding a profile's fields with classic
env vars (`EVTURA_MCP_URL`, `EVTURA_API_KEY`, `EVTURA_INSECURE_SKIP_VERIFY`,
`EVTURA_CA_CERT_PATH`, `EVTURA_TIMEOUT_MS`), applied on startup and on
every `switch_profile` call. **The repo's shipped `.mcp.json` no
longer forwards those five vars, though** — only `EVTURA_CONFIG_FILE` is
declared there, so the config file's own fields are the only way to set
URL/key/TLS/timeout when the shim is launched the normal way (and
`"defaultProfile"` is the only way to set which one starts active — no env
var exists for that at all, unlike the others). The override mechanism
still applies if the shim is invoked directly with a different `.mcp.json`
— e.g. `make test-shim`, or a hand-written custom MCP config elsewhere.

### The demo setup in this repo

This repo's own `.mcp.json` sets `EVTURA_CONFIG_FILE` to
`../demo/keys/claude.config.json`, the profiles file that the
Evtura demo (github.com/evtura/demo, checked out next to this repo as
`../demo`) writes when it deploys and activates: an `Amber` profile plus one per sample user it created
(`Izzy`, `Walter`, `Sam`, `Suzy`), each reading
its key from a file in that folder. A user who deployed that way and
opens this repo needs no config file of their own, and can
`switch_profile` between those users straight away.

That entry is for the demo only: it reads that file and nothing else, so
the default path isn't used from this repo, and without the local
deployment the shim fails to start, naming the missing file. For any
other deployment, the user adds the shim to their own MCP config, with
`EVTURA_CONFIG_FILE` pointing at their own file or left out to use the
default path. With no config file at all, the shim fails to start with a
clear error telling the user to create one.

If Claude can't connect to the demo, or the user is asked to choose a
profile, see
https://evtura.ai/docs/getting-started/demo/troubleshooting#ai-assistant-and-ai-workflows.

## If the server answers 503

A profile that connects but gets `503` with `"This Deployment isn't
activated, so it serves only /api/v1/activation."` isn't misconfigured
— that Evtura Deployment hasn't been activated yet (or has stopped),
and serves neither REST nor MCP until it is. See the
`evtura-activation` skill; activation is REST-only and needs the admin
user's API key.

## Reloading the file from chat

The shim always exposes a `reload_config` tool (regardless of profile
count). Calling it with no arguments re-reads the config file from disk
and updates the shim's in-memory profile list — additions, removals, and
edits since startup all take effect immediately, no restart or reconnect
needed. It reports a summary (`added: ...`, `removed: ...`, `modified:
...`) and never crashes the shim on a bad edit — an invalid JSON file just
returns an error result and leaves the previously-loaded profiles intact
and usable. **It does not touch the live connection** — if the
currently-active profile's own values were edited, the running connection
still uses the old values until `switch_profile` is called for that
profile again (see below). The active profile stays as it is — a reload
never picks one. If the active profile was **removed** from the file, the
shim disconnects and the session goes back to no profile, rather than
switching to another.

## Switching environments from chat

When there are currently **2 or more** loaded profiles, or no profile is
active (both can change at runtime via `reload_config` — the shim checks
this live, not just at startup), it also exposes `switch_profile`.
Calling it with
`{"profile": "<name>"}`:
- Opens a fresh connection to the target profile's server and confirms it
  actually responds before committing to the switch.
- On success, tears down the old connection, makes the new one active, and
  notifies Claude that the tool/prompt/resource list changed (different
  environments can expose different things depending on the API key's
  role) — no restart needed.
- On failure (unreachable server, bad auth, etc.), leaves the *previous*
  environment active and untouched, and reports what went wrong.

So the full workflow for "I just added a new environment to the file
while Claude is already connected" is: call `reload_config`, then
`switch_profile` to it if you want to start using it right away —
neither step requires restarting Claude or reconnecting the MCP server.

## Helping the user create or edit this file

1. Ask for each environment's name, URL, and API key — or, better, the
   path of a file that holds the key (`apiKeyFile`), so the key never
   has to be typed into chat; ask about TLS
   (self-signed cert → `caCertPath` or, last resort,
   `insecureSkipVerify`) and timeout only if they bring it up — don't ask
   about every optional field by default.
2. If editing an existing file, read it first and preserve untouched
   entries/fields exactly (append/edit/remove objects in the `profiles`
   array — don't touch other entries). **Never echo an existing `apiKey`
   value back into chat** — only ever restate values the user just typed
   in the same turn, not ones you read back from a previously-saved file.
3. Create `~/.evtura/claude/plugin/` if it doesn't exist, then write the
   file as pretty-printed JSON matching the shape above (a top-level
   `"profiles"` array, each entry with its own `"name"`).
4. After writing, run `chmod 600` on the file (it holds plaintext API
   keys — same trust model as the env vars this replaces, but worth
   locking down since it's now a persistent file on disk) and tell the
   user to restart Claude (or reconnect the `evtura` MCP server) for the
   change to take effect — there's no plugin install step, the dev MCP
   server is just a `.mcp.json` entry Claude Code auto-discovers.
5. If the user only has one environment, there's no reason to push them
   toward a multi-profile file — a single-entry `profiles` array is
   simpler until they actually need a second environment. Even then the
   shim starts with no profile; add `"defaultProfile"` only if they want
   it to connect as that entry at startup.

## Docs

Give the user the matching link when it helps; fetch the page when you
need more detail than this skill has.

- https://evtura.ai/docs/getting-started/demo/explore#your-ai-assistant -
  opening this repo in Claude Code and choosing a profile, for the demo.
- https://evtura.ai/docs/getting-started/demo/troubleshooting#ai-assistant-and-ai-workflows
  - when the assistant can't connect or asks for a profile.
- https://evtura.ai/docs/features/api#mcp-server - Evtura's MCP server,
  which the shim proxies to.
