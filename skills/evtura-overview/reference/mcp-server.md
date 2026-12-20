# Evtura™ MCP Server

## Contents
- Connecting
- Discovering the live catalog (don't trust a static list)
- Two-layer authorization
- Worked example: calling a tool
- Prompts and resources

Evtura™ embeds an MCP server as a **second interface onto the same
resources** the REST API manages — same data, same authorization rules,
same underlying manager code. Two REST features aren't on MCP:
activation (`/activation`) and the Envoy node admin proxy
(`/envoy/nodes/{uuid}/envoy-admin/*`). Prefer MCP over REST when you're acting as
an interactive assistant guiding a user through a task (prompts and
resources give you ready-made guidance and reference content); prefer
REST when you need precise control over HTTP semantics, pagination, or
you're integrating from a non-MCP client.

## Connecting

- **Transport**: Streamable HTTP (no stdio) at `POST`/`GET`/`DELETE
  {baseURL}/api/v1/mcp` — the same Echo listener, port, and TLS
  configuration as the REST API. See [rest-api.md](rest-api.md)'s "Base
  URL" section.
- **Auth**: identical `Authorization: Bearer <api-key>` header, same keys
  as REST. There is no separate MCP credential or session token beyond
  the MCP protocol's own session handling on top of this header.

If connecting fails with `503` and the message `"This Deployment isn't
activated, so it serves only /api/v1/activation."`, the Deployment needs
an activation code first — the MCP endpoint isn't served until then.
See the `evtura-activation` skill (REST-only).

## Discovering the live catalog (don't trust a static list)

As of this writing, Evtura™'s MCP server exposes:

- **14 tools**: `workspace`, `envoy_server`, `envoy_node`, `envoy_config`,
  `otel_config`, `cert`, `user`, `ai_provider` — one tool per resource
  domain — plus the validation workflow tools, one per resource and per
  base path: `validation_workflow`, `validation_subflow`, `validation_run`
  (a workspace's) and `validation_workflow_global`,
  `validation_subflow_global`, `validation_run_global` (global, needing a
  role granted for all workspaces). Each accepts an `operation` field:
  `create`, `get`, `list`, `update` (full replace), `patch` (RFC 7396
  merge patch), `delete`, `get_admin`, `update_admin`, `patch_admin`,
  and `list_queue`/`get_queue` for queued changes. Some tools add their
  own, such as `list_snapshots` on `envoy_node`,
  `create_api_key`/`list_api_keys` on `user` (which has no queue
  operations, since user changes aren't queued), or
  `list_questions`/`answer`/`abort` on the run tools.
- **10 prompts**: `create_workspace`, `create_envoy_server`,
  `create_envoy_node`, `create_envoy_config`, `create_otel_config`,
  `create_cert`, `create_user`, `assign_role`, `create_ai_provider`,
  `answer_workflow_question`.
- **11 resources**, all under the `evtura://docs/*` URI scheme:
  `evtura://docs/{workspace,envoy_server,envoy_node,envoy_config,
  otel_config,cert,user,ai_provider,validation_workflow,sharing,status}`.

This list **will drift** as domains are added — always confirm the
current, authoritative set by calling `tools/list`, `prompts/list`, and
`resources/list` on a live connection rather than trusting this
paragraph as permanent fact. The per-domain `evtura-*` skills (linked
from [product-overview.md](product-overview.md)) document each tool's
`operation` values and required fields precisely, verified against the
real code as of this writing — same caveat applies if a domain has since
changed.

## Two-layer authorization

Reaching the MCP endpoint at all requires the coarse `mcp-server-user`
role (or an equivalent direct ACL on the `mcp` object) — see
[product-overview.md](product-overview.md)'s RBAC section. That's
**layer 1**, and it grants no resource permissions by itself.

**Layer 2** happens on every individual tool call: Evtura™ resolves the
target workspace from the call's arguments (the same
resource-type-dependent logic REST uses — from the request body, a query
parameter, or not applicable at all depending on the resource) and
checks the caller's role/ACL grants for that specific
`(workspace, resourceType, action)`, exactly as if the equivalent REST
endpoint had been called. A user with `mcp-server-user` but no
`cert-manager` grant, for example, can open a session and list tools,
but a `cert` tool call with `operation: "create"` still gets denied.

## Worked example: calling a tool

MCP messages are JSON-RPC 2.0. A `tools/call` request to list workspaces
via the `workspace` tool:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "workspace",
    "arguments": {
      "operation": "list",
      "limit": 20
    }
  }
}
```

Example response — the tool's result content mirrors the REST list
envelope (`{offset, limit, total, items}`), serialized as text content:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\"offset\":0,\"limit\":20,\"total\":1,\"items\":[{\"uuid\":\"018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6\",\"name\":\"sales-main-web\",...}]}"
      }
    ]
  }
}
```

Creating a resource follows the same shape with `operation: "create"`
and a `body` argument matching the REST `POST` schema for that domain —
see that domain's `evtura-*` skill for the exact fields.

## Prompts and resources

- **Prompts** (`prompts/get` with `{name, arguments}`) are
  **user-invoked**, not assistant-invoked — think of them as slash
  commands a human picks from a menu to seed a conversation with
  guidance, not something an assistant calls autonomously mid-task. Each
  `create_<domain>` prompt walks through that domain's required fields
  and dependency prerequisites (e.g. "list nodes first" for
  `create_envoy_config`). `assign_role` turns a natural-language request
  like "assign role for CRUD for envoy server on workspace foo" into the
  exact role name to grant, using the pattern in
  [product-overview.md](product-overview.md)'s RBAC section.
- **Resources** (`resources/read` with `{uri}`) are addressable reference
  content — the `evtura://docs/*` resources serve the same underlying
  knowledge as the per-domain `evtura-*` skills, but scoped to what's
  built into the running Evtura™ binary rather than these bundled
  copies. If the two ever disagree, the live `evtura://docs/*` resource
  reflects the actual deployed version; the skills' copies may lag
  behind a newer Evtura™ release.
