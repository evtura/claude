---
name: evtura-ai-provider
description: Create, read, update, delete, and manage admin settings for Evtura AI providers (a Claude account's credentials plus the Claude models available on it) via REST, including embedded model management, validation-gated commits, and queue-backed async writes. Use when the user wants to create/list/update/delete an Evtura AI provider, add or remove a model on one, or asks which provider and model a validation workflow can run on.
---

# Evtura AI provider

This skill covers the `ai_provider` resource specifically. For what
Evtura is, the full resource dependency graph, RBAC roles, REST auth
conventions (base URL, `Authorization: Bearer <api-key>` header, how to
craft a request/response from the spec), and versioning/status
conventions, see the `evtura-overview` skill. For the async queue +
`PATCH` pattern used by the endpoints below, see
`evtura-overview/reference/rest-api.md`'s "Async queue & PATCH"
section — every mutating endpoint here follows it.

An AI provider holds the credentials (`apiKey`) for one **Claude**
account plus the set of Claude models Evtura may use through it. Claude
is the only vendor, and the vendor is part of the URL
(`/api/v1/ai/claude/...`), so **a request never carries a `provider`
field** — reads report `provider: "claude"` so a client holding only a
UUID can tell what it has. Unlike almost every other Evtura resource,
**an AI provider has no `workspace` field at all** — it's
global/unscoped, like User and Workspace, because a global validation
workflow needs a model to call regardless of which workspace triggered
it. A model is **not** a separate resource — it's a flat array embedded
directly on the provider (`models[]`), identified by
`(provider uuid, model id)`.

## Fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` / `description` | string | No | For identification. |
| `apiUrl` | string (1-512 chars) | No | Override for the Claude API base URL — the **origin only** (scheme, host, optional port), with **no `/v1` path**; Evtura appends `/v1/...` itself. Omit to use `https://api.anthropic.com`. |
| `apiKey` | string (1-512 chars) | Yes, on every POST/PUT | **Write-only** — never returned by any read. Stored in **plaintext** — avoid asking a user to paste a key directly into chat if there's another way to get it into Evtura, same caution as the `evtura-cert` skill gives for private keys. PUT is a full replace, so it must be resent every time; omit on PATCH to leave it unchanged. |
| `models` | array of `AiModelEntry`, `minItems: 1` | Yes, on every POST/PUT | See below. On PUT/PATCH-with-`models`, this is a **full replace** matched by `id` — omitting a previously-live id removes it (blocked if that model is still referenced elsewhere); omitting `models` entirely from a PATCH means "unchanged". |
| `provider` | string, always `claude` | — | **Read-only.** Returned on reads only — it's not part of any request body, so don't send it. |

`AiModelEntry` (required: `id`):

| Field | Type | Notes |
|---|---|---|
| `id` | string (1-256 chars) | The model identifier exactly as the Claude API knows it, e.g. `"claude-opus-5"`. Unique among the provider's live models. Renaming = remove the old id + add the new id in the same request — blocked if the old id is still referenced. |
| `addedAt` | string date-time, read-only | When this id first went live. Resets if removed and re-added. |

A model has **no effort/tier attribute** — each Claude model advertises
its own supported effort levels, and a validation workflow stage picks
its model by id and (optionally) states a portable `effort` of its own.
See the `evtura-validation-workflow` skill.

Read-only, system-generated: `uuid`, `provider`, `versionId`,
`versionTrigger`, `createdAt`, `updatedAt`, `deletedAt`, `syncStatus`.
**No `validationStatus` field exists anywhere** — a model only ever
lands in `models[]` once it has already passed validation (see
"Validation" below), so there's nothing to report after the fact.

## Dependency graph

- **References:** none (it's unscoped — no `workspace` field).
- **Referenced by:** `WorkflowDefinition` and `Subflow` — each names one
  provider (by uuid) and a default `model` id from that provider's set,
  and a stage may override the model with another id of the same
  provider. See the `evtura-validation-workflow` skill. Removing a model
  id that's still referenced, deleting the provider, disabling it, or
  narrowing its `sharing` is rejected while a dependent still needs it
  (see "Admin settings" below). Only an enabled definition or subflow, and
  only its current version, is a dependent: a disabled or deleted one, or
  an earlier version, blocks nothing. Enabling a disabled one again is
  refused (400, naming the provider) while its provider is disabled,
  deleted or not shared with it.

## REST API

Base path `/api/v1/ai/claude` (spec: `openapi/ai_provider.yaml`, plus
`openapi/common.yaml` for shared schemas/params). Every mutating
endpoint here is queue-backed (`202` + `queueUuid`) — see
`evtura-overview/reference/rest-api.md`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/providers` | List (global — no `workspace` filter) |
| POST | `/providers` | Create, with a full initial `models[]` |
| GET | `/providers/{uuid}` | Get (models embedded, `apiKey` never returned) |
| PUT | `/providers/{uuid}` | Full replace, including `apiKey` and the complete `models[]` |
| PATCH | `/providers/{uuid}` | RFC 7396 merge-patch over any subset of the Put fields |
| DELETE | `/providers/{uuid}` (+`forceDelete` query) | Blocked while an enabled definition or subflow uses the provider or one of its models, or while locked (`423`) |
| GET | `/providers/{uuid}/queue` | List queue entries |
| GET | `/providers/{uuid}/queue/{queueUuid}` | Get one queue entry's status |
| GET | `/providers/{uuid}/admin` | Get admin settings |
| PUT | `/providers/{uuid}/admin` | Full replace admin settings |
| PATCH | `/providers/{uuid}/admin` | Merge-patch admin settings |

Every request body may hold only the fields its schema lists; any other field,
such as a read-only field copied from a GET response (`versionId`,
`createdAt`), is refused with 400. Build an update body from the fields you
mean to set, not from a GET response.

There's also a **read-only, workspace-scoped discovery endpoint**,
described in the `evtura-workspace` skill's spec rather than this one:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/workspaces/{uuid}/ai-providers` | List every provider visible to this workspace via `sharing` (see `evtura-workspace` skill) |

That view is secret-redacted (`apiUrl`/`apiKey`/`disabled`/`sharing`
all omitted; each model is `{id, addedAt}`) and excludes disabled
providers — it's the read path for a workspace user picking a provider
and model for a workspace-scoped validation workflow, since the main
`/providers` CRUD surface is unscoped and needs a wildcard-scoped grant
most workspace users won't have.

### Validation

Every create and update is validated **before anything is written**.
Evtura reads the Claude account's own model list and installed-skill
list through the Claude API using the provider's credentials, then
checks that every requested model `id` is in that list and that the
skills Evtura requires are installed on the account. Those are the 14
skills of the Evtura toolkit for Claude: `crafting-envoy-xds`,
`evtura-ai-provider`, `evtura-cert`, `evtura-envoy-config`,
`evtura-envoy-node`, `evtura-envoy-server`, `evtura-envoy-snapshot`,
`evtura-mcp-server`, `evtura-otel-config`, `evtura-otel-snapshot`,
`evtura-overview`, `evtura-user`, `evtura-validation-workflow` and
`evtura-workspace`. It's a single pass
— two Claude API calls in total, not one per model, and no per-model
test prompt is sent.

If anything fails, the **entire request is rejected**, naming which
model (or skill) and why — nothing is written, the previous version is
untouched, and a rejected create never produces a fetchable resource (a
follow-up `GET` 404s). The check runs unconditionally, even for a model
id unchanged from what's already live, so a key that has since been
revoked fails an otherwise trivial update.

The rejection surfaces on the queue entry (`status: "failed"` with a
`statusMessage`), not on the `202`. Because validation finishes in one
step, the entry goes straight from `processing` to `done`/`failed` — no
intermediate progress message is reported.

### Worked example

```
POST /api/v1/ai/claude/providers
Authorization: Bearer <api-key>

{
  "name": "anthropic-primary",
  "apiKey": "sk-ant-...",
  "models": [
    { "id": "claude-opus-5" }
  ]
}
```

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-a2c3-7d44-8b5f-7e5c9b3d2f16",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET /providers/{uuid}/queue/{queueUuid}` until `status: "done"`
(watch for `"failed"` with a message naming the bad model), then
`GET /providers/{uuid}` for the live resource — `apiKey` will be absent
from the response even though it was accepted on write, and `provider`
will read `"claude"`.

To add a model later without resending the key, PATCH with the **full**
new model set:

```
PATCH /api/v1/ai/claude/providers/{uuid}
{ "models": [ { "id": "claude-opus-5" }, { "id": "claude-sonnet-5" } ] }
```

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the `evtura-mcp-server`
skill), the `ai_provider` tool does the same thing as the REST
endpoints above — operations `list`, `get`, `create`, `update`,
`patch`, `delete`, `get_admin`, `update_admin`, `patch_admin`,
`list_queue`, `get_queue`. There is no separate `ai_model` tool —
model management is folded into `ai_provider`'s `body.models[]`. Call
`tools/list` to confirm it's actually available before assuming so;
REST is the only path guaranteed to work everywhere.

## Admin settings

`locked`, `disabled`, `sharing` — but `sharing` here has only **3** of
the standard 4 values: `none` | `selectedWorkspaces` | `allWorkspaces`.
There is no `selfWorkspaceOnly` option (rejected at request-validation
time, before ever reaching the queue) since a provider has no home
workspace to be "self" relative to — an exception to the 4-value type
documented in `evtura-overview/reference/sharing.md`. A freshly created
provider always starts `locked: false`, `disabled: false`,
`sharing: none`; these three fields aren't accepted on the main
create/update body and are reachable only through `.../admin`. `PUT
.../admin` is a full replace — omitting `sharing` resets it to `none`,
and omitting `locked` or `disabled` sets it to `false`. Use `PATCH
.../admin` to change one setting.

A workspace workflow or subflow can use the provider only if it's shared
with that workspace; a global one can use any enabled provider. A
subflow shared with other workspaces needs its provider shared with each
of them too. Every run that uses the provider is billed to its Claude
account and counts against its quota, and the resources it checks are
sent through it: to separate billing per team, or between global and
workspace workflows, create one provider per account (or per Claude
workspace key) and share each only where it should be used.

Changing `disabled`/`sharing` is **dependents-aware**: disabling is
blocked outright while *any* `WorkflowDefinition` or `Subflow` (global
or workspace-scoped) depends on this provider; narrowing `sharing` (to
`none`, or to `selectedWorkspaces` that would exclude a dependent's
workspace) is blocked only by a **workspace-scoped** dependent — a
global one bypasses the sharing check on its own reads, so it never
blocks narrowing. Widening `sharing` is always allowed.

```
PATCH /api/v1/ai/claude/providers/{uuid}/admin
{ "disabled": true }
```
→ `202`, and the queue entry fails with a message containing `"in use"`
if a dependent still exists.

While `locked` is true, a PUT, PATCH or DELETE of the provider is
refused with `423` (`resource is locked and cannot be changed`). The
`.../admin` endpoints stay allowed, so `PATCH .../admin` with
`{ "locked": false }` unlocks it.

## Status fields

`syncStatus` (cluster-replication applied/out-of/errors — unrelated to
model validation) plus the queue `status` field on
`GET .../queue[/...]`. The queue enum is the 8-value variant, but
`waiting` is not reported by any provider operation today — expect
`pending` → `processing` → `done`, or `failed` with a `statusMessage`
when validation rejects the request.

## Docs

When it helps, give the user the matching link; when you need detail
this skill doesn't have, fetch the page (WebFetch, or a web-fetch agent).

- https://evtura.ai/docs/reference/ai-providers — fields, relationships,
  `#models` (the account check and required skills) and
  `#admin-settings`.
- https://evtura.ai/docs/features/ai — what validation workflows do and
  what they send to the provider.
- https://evtura.ai/docs/limitations/ai-limits#each-workflow-run-costs-money
  — billing and quota.
- https://evtura.ai/docs/limitations/multi-tenancy-limits#a-shared-ai-provider
  — sharing a provider.
