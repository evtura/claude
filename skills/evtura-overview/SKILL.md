---
name: evtura-overview
description: Provides product knowledge, REST API reference (with a bundled OpenAPI spec), and MCP server usage guidance for Evtura™ AI platform, a Go control plane for managing Envoy proxies, with its built-in Evtura OpenTelemetry module. Use when answering questions about Evtura™'s resources (workspaces, certs, Envoy servers/nodes/configs, Otel configs, AI providers, validation workflows, users, RBAC), crafting or explaining Evtura™ REST API requests and example responses (including the async queue + PATCH pattern most mutations follow), or connecting to and calling Evtura™'s embedded MCP server (tools, prompts, resources).
---

# Using Evtura™

Evtura™ AI platform is a Raft-clustered, PostgreSQL-backed Go control plane for
managing **Envoy proxies**, with its built-in **Evtura OpenTelemetry module**. It exposes
its functionality two ways, sharing one listener/TLS/auth:

- **REST API** — standard HTTP, described by a bundled OpenAPI spec.
- **MCP server** — Streamable HTTP at `/api/v1/mcp`, with tools, prompts,
  and reference resources for use by an AI assistant. It needs the
  `mcp-server-user` role, and covers everything but activation and the
  Envoy node admin proxy.

**Evtura is in free public beta.** It's free, features may change or be
removed, and it is **not intended for production use**. Upgrades between
beta versions may not be backward compatible (APIs and data formats can
change). The production release is planned for 2027. Say so when a user
asks about production use, support or upgrades.

The OpenTelemetry module supports **metrics** pipelines only.

Both authenticate the same way: `Authorization: Bearer <api-key>` on
every request. Ask the user for a real host/port/key rather than
assuming defaults — see [reference/rest-api.md](reference/rest-api.md).

## Quick start

**REST** — list workspaces:
```
GET https://<host>:<port>/api/v1/workspaces
Authorization: Bearer <api-key>
```

**MCP** — connect a Streamable HTTP client to
`https://<host>:<port>/api/v1/mcp` with the same header, then call
`tools/list` to see what's available before assuming any tool exists.

## Core reference

- [reference/product-overview.md](reference/product-overview.md) — what
  Evtura™ is, the resource model, dependency graph, admin settings,
  versioning, and RBAC roles. **Start here** for "what is Evtura™" /
  "how does X relate to Y" questions.
- [reference/rest-api.md](reference/rest-api.md) — authentication, base
  URL, the OpenAPI spec-file map, pagination/error conventions, and the
  method for crafting a request and a plausible example response from
  the spec (which has no whole-body examples, only per-field ones).
- [reference/mcp-server.md](reference/mcp-server.md) — connecting,
  today's tool/prompt/resource catalog (confirm live via
  `tools/list`/`prompts/list`/`resources/list` — it will drift), the
  two-layer authorization model, and a worked `tools/call` example.
- [reference/sharing.md](reference/sharing.md) — the cross-resource
  sharing mechanism (who can reference a Cert/Envoy node/Envoy
  config/Otel config), identical in REST and MCP.
- [reference/status.md](reference/status.md) — every resource's
  read-only status fields (`clusterSyncStatus`, `runtimeStatus`,
  `publishStatus`, `connectionStatus`, etc.) and how they differ —
  the field names and shapes are **not** uniform across resource types.

## Resource reference

Each resource domain has its own standalone skill — fields, dependency
graph, REST endpoint table with a worked request/response, a brief note
on the equivalent dev-MCP-server tool, admin settings, and status fields.
Each one bundles its own OpenAPI file plus a copy of `common.yaml`, so it
works independently even if only that one skill is installed:

- **evtura-workspace** — the top-level container everything else belongs to
- **evtura-cert** — TLS certificate material
- **evtura-envoy-server** — the ADS/xDS endpoint Envoy proxies connect to
- **evtura-envoy-node** — registered Envoy proxy instances
- **evtura-envoy-config** — bundles of xDS resources published to nodes
- **evtura-otel-config** — pipelines of the Evtura OpenTelemetry module + global settings
- **evtura-ai-provider** — a Claude account's credentials and the
  models available on it, referenced by validation workflows
- **evtura-validation-workflow** — AI-driven gates on another resource's
  create/update/delete (workflow definitions, reusable subflows, and
  the runs they produce), through REST or the `validation_*` MCP tools
- **evtura-user** — users, API keys, RBAC role/ACL grants
- **evtura-activation** — activating a Deployment; REST-only, admin
  user only

**If every request returns `503` "This Deployment isn't activated"**,
the Deployment needs an activation code before it serves anything else
(REST or MCP) — see the `evtura-activation` skill.

## Examples

- [examples/end-to-end-envoy-setup.md](examples/end-to-end-envoy-setup.md)
  — a complete, working setup from nothing: Workspace → Cert → Envoy
  server → Envoy node → Envoy config, each step's real request/response,
  in both REST and MCP form, plus how to verify it's actually live
  afterward. Follow this pattern (create in dependency order, capture
  each `uuid`, feed it forward) for any multi-resource task.
- [examples/end-to-end-otel-pipeline-setup.md](examples/end-to-end-otel-pipeline-setup.md)
  — a complete, working OpenTelemetry metrics pipeline from nothing:
  Workspace → Cert (named in the receiver's `tls` block) → receiver → exporter →
  processor → service pipeline, each step's real request/response, in
  both REST and MCP form, plus how to verify it's live.

## Docs

The product docs are at https://evtura.ai/docs. When it helps, give the
user the matching link; when you need detail this skill doesn't have,
fetch the page (WebFetch, or a web-fetch agent).

- https://evtura.ai/docs — what Evtura is; https://evtura.ai/docs/key-terms
  — the terms (Deployment, Portal, Activation Code, snapshot, …).
- https://evtura.ai/docs/availability — beta status and the production
  release.
- https://evtura.ai/docs/reference/overview — the resources and how they
  relate.
- https://evtura.ai/docs/reference/conventions — authentication,
  `#updating-full-replace-or-merge-patch`, `#listing-and-filtering`,
  `#errors`, `#asynchronous-changes`, `#status-fields`,
  `#admin-settings`, `#sharing`, `#protected-dependencies`,
  `#checks-between-workspaces`, `#settings-that-keep-workspaces-apart`.
- https://evtura.ai/docs/features/api#mcp-server — the MCP server.
- https://evtura.ai/docs/features/multi-tenancy — workspaces, sharing and
  RBAC; https://evtura.ai/docs/limitations/multi-tenancy-limits#access —
  access caveats.
- https://evtura.ai/docs/getting-started/install-evtura — installing
  Evtura.

## Raw OpenAPI spec

[openapi/](openapi/) holds `common.yaml` (shared schemas/params), the one
domain file without a resource skill of its own; it is also copied into
every `evtura-*` skill's own `openapi/` directory since their domain files
`$ref` it. The other 10 domain files
(`workspaces.yaml`, `cert.yaml`, `envoy_server.yaml`, `envoy_node.yaml`,
`envoy_config.yaml`, `otel_config.yaml`, `ai_provider.yaml`,
`validation.yaml`, `user.yaml`, `activation.yaml`) each live in their
respective `evtura-*` skill's own `openapi/` directory — see "Resource
reference" above.
