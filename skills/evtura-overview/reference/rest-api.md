# Evtura™ REST API

## Contents
- Authentication
- Base URL
- Spec file map
- Conventions (pagination, versioning, responses/errors, admin sub-objects, async queue & PATCH)
- How to craft a request and a plausible example response
- Worked example: create and read back a Workspace

## Authentication

Every request needs:

```
Authorization: Bearer <api-key>
```

The scheme `Bearer` (matched in any case, so `bearer` works too), a single
space, then the key. This
applies to **every** endpoint in every spec file, including the MCP
endpoint (see [mcp-server.md](mcp-server.md)) — there is no separate MCP
credential. This requirement is **not** written down anywhere in the
OpenAPI spec itself (no `securitySchemes` block exists in
`openapi/common.yaml` or any other spec file) — it's enforced purely in
Go middleware, so this doc is the only place it's documented. Getting the
header wrong produces a 401 with one of these exact messages:

- Missing/malformed header: `"Invalid Authorization header format, expected 'Bearer <key>'"`
- Unknown key: `"Invalid key in Authorization header"`
- Expired key: `"Expired API key in Authorization header"`

**Getting a key**: a fresh Evtura™ deployment seeds a bootstrap admin API
key from the `ADMIN_BOOTSTRAP_API_KEY` environment variable, valid for
**24 hours only** — it's meant to be used once to create a permanent key
(via the `user` resource's API-key operations, see the `evtura-user`
skill) before it expires. Ask the user for a valid key and host/port
rather than guessing one — key values are deployment-specific secrets,
never hardcode or invent one.

## Base URL

Every path below is relative to `https://<host>:<port>/api/v1...`. TLS is
on by default even for local development deployments — don't assume a
plain `http://` URL works. The host, port, and whether the deployment
trusts a self-signed cert are all environment-specific; confirm with the
user rather than assuming a default like `localhost:20500`.

## Spec file map

Each domain's OpenAPI file lives in its own `evtura-<resource>` skill's
`openapi/` directory (plus a copy of `common.yaml`, which every domain
file `$ref`s for shared parameters/responses/schemas) — there is **no**
single stitched root spec, and no single shared `openapi/` directory
holding all of them. `common.yaml` (no resource skill of its own) stays
in this skill's own [`openapi/`](../openapi/).

| File | Base path | Domain | Lives in |
|---|---|---|---|
| `common.yaml` | — | Shared schemas/params/responses only, no paths of its own | `evtura-overview` (+ a copy in every `evtura-*` skill) |
| `workspaces.yaml` | `/api/v1` | Workspaces | `evtura-workspace` |
| `user.yaml` | `/api/v1` | Users, API keys, RBAC role/ACL grants | `evtura-user` |
| `cert.yaml` | `/api/v1/secrets` | TLS certificates | `evtura-cert` |
| `envoy_server.yaml` | `/api/v1/envoy` | Envoy xDS/ADS server config | `evtura-envoy-server` |
| `envoy_node.yaml` | `/api/v1/envoy` | Envoy proxy instance registration | `evtura-envoy-node` |
| `envoy_config.yaml` | `/api/v1/envoy` | Envoy xDS resource bundles + publishing | `evtura-envoy-config` |
| `otel_config.yaml` | `/api/v1/otel` | Evtura OpenTelemetry module pipeline configs + global settings | `evtura-otel-config` |
| `ai_provider.yaml` | `/api/v1/ai/claude` | Claude AI provider credentials + embedded models | `evtura-ai-provider` |
| `validation.yaml` | `/api/v1/validation/workflow` (global) + `/api/v1/workspaces/validation/workflow` (workspace) | Workflow definitions, subflows, runs + questions | `evtura-validation-workflow` |
| `activation.yaml` | `/api/v1` | Deployment activation (`/activation`) — the only routes an unactivated Deployment serves | `evtura-activation` |

Each domain's full endpoint table and worked examples are in that
resource's own skill — see [product-overview.md](product-overview.md)
for the full list.

## Conventions

### Pagination (list endpoints)

Query parameters: `offset`, `limit`, `orderBy`, `orderDirection`
(`asc`/`desc`), `fields` (sparse fieldset), `filter`/`betafilter`,
`draft`, `draftVersion`, `versionID`, `validate`. Nearly every list
endpoint also requires `workspace` (a workspace UUID) since almost
everything is workspace-scoped. A filter has the form
`field:operator:value`, for example `filter=name:eq:production`.

Response envelope:

```json
{ "offset": 0, "limit": 20, "total": 3, "items": [ /* ... */ ] }
```

Each list item carries `synced` (`true` once its current version is on
every Evtura instance) instead of the full `clusterSyncStatus`.

**Exception**: `GET /api/v1/users/{userName}/api-keys` (`ApiKeyList` in
`user.yaml`) returns a **bare JSON array**, no envelope — the one list
endpoint that doesn't follow this pattern.

### Versioning

Every update creates a new version. `versionId`/`versionID` values are
monotonically *increasing* but not sequential (version 100 might be
followed by 411) — compare relative magnitude, never assume `+1`. Use
`draft`/`draftVersion`/`versionID` query params on get/list to inspect a
specific version instead of the latest.

### Responses and errors

Almost every non-`GET` endpoint (and every non-200 status on every
endpoint, across the spec files — `activation.yaml`'s own `ActivationResponse` is the one exception) responds with one shared schema,
`Response`:

```json
{ "code": 200, "message": "Update successful", "uuid": "<uuid>", "versionID": 411 }
```

`common.yaml` also defines a separate `Error{reason, field}` schema
(plus a `defaultError` response wrapping it) — but as of this writing
**no path in any spec file actually references `Error`/`defaultError`**;
every operation's response list points at `Response` instead, success or
failure. Treat `Error`/`defaultError` as unused spec scaffolding, not
something to expect on the wire.

For validation failures specifically, expect `message` to contain text
shaped like `"field=<fieldName> reason=<human-readable reason>"` —
every field-level validation error is formatted this way before it's
wrapped into the response body.

Other statuses: `401` for a missing or invalid key, `403` when the user
lacks permission, `404` when the resource isn't found, and `423` when a
locked resource is updated.

Most resources have an optional `name` (1–128 characters) and
`description` (1–256 characters).

A `503` whose `message` is `"This Deployment isn't activated, so it
serves only /api/v1/activation."` on **every** path means the
Deployment hasn't been activated (or has stopped) — see the
`evtura-activation` skill.

### Admin sub-objects

Any resource with an `/admin` sub-path (`GET`/`PUT`/`PATCH
.../{uuid}/admin`) exposes `locked`, `disabled`, and — for Cert, Envoy
node, Envoy config, Otel config, AI provider, and Subflow — `sharing`
(Workflow definition has `appliesTo` instead, global-only). See
[sharing.md](sharing.md). `locked` and `disabled` are optional and
default to `false`: a `PUT .../admin` that leaves one out sets it to
`false`, and a `PATCH .../admin` that leaves it out keeps it. So use
`PATCH` to change one admin setting, or a `PUT` will unlock or re-enable
the resource. A locked resource refuses updates with `423`.

### Async queue & PATCH

**Almost every mutation is now queue-backed.** `POST`/`PUT`/`PATCH`/
`DELETE` on a resource (and `PUT`/`PATCH` on its `/admin` sub-object)
respond `202` instead of a synchronous `200`:

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "<resource-uuid>",
  "queueUuid": "<queue-entry-uuid>"
}
```

Poll `GET <base>/{uuid}/queue/{queueUuid}` for status, or just list
recent entries with `GET <base>/{uuid}/queue` (paginated):

```json
{
  "queueUuid": "...", "resourceUuid": "...",
  "operation": "create",
  "status": "done",
  "statusMessage": "",
  "createdAt": "2026-01-15T10:30:00Z"
}
```

`operation` is `create`\|`update`\|`delete`\|`admin_update` (PUT and
PATCH on `/admin` aren't distinguished once queued — both produce
`admin_update`). `status` is `pending`\|`processing`\|`done`\|`failed`\|
`error`\|`aborted`\|`superseded`, plus an 8th value, `waiting`, on the
queues of Cert, Envoy server, Envoy node, Envoy config, Otel config, AI
provider and validation-workflow definitions/subflows. `waiting` means
the change is committed and resumes by itself. Depending on the
resource, it is held by a validation workflow (Envoy server, node,
config and Otel config), waits for every cluster member to confirm it
(Cert, Envoy config, Otel config), or waits for the changes it causes
elsewhere: a Cert waits for the configs that use it to be queued, and an
Envoy or Otel config for the snapshot it changes to be validated.
`statusMessage` says what it waits for. A change held by a workflow then
ends `done` (approved) or `failed` (rejected, with the workflow's
reason); see the `evtura-validation-workflow` skill for inspecting,
aborting or answering that run. Workspace and User changes never wait.
`done` entries aren't deleted, just marked — a client polling right
after success sees `done`, not a 404 — until a later cleanup sweep
removes them. `superseded` means a later change for the same resource
was queued and claimed first, so this one was abandoned. `error` means
an internal problem while processing, not a rejection of the request
itself; a rejection instead shows up as `failed` with a `statusMessage`.
A rejected create never produces a fetchable resource — `GET` still
404s.

**`PATCH`** is new alongside `PUT` on nearly every resource and its
`/admin` sub-object: `Content-Type: application/merge-patch+json`, body
is an RFC 7396 JSON Merge Patch — any subset of the resource's own
`*UserProvidedPut` (or `*Admin`) fields. A field set to `null` resets
it; an omitted field is left unchanged. Once enqueued, a PATCH is
indistinguishable from a PUT — same `operation`/`status` lifecycle.
Arrays are replaced whole, even in a PATCH: to change one entry of an
array such as an Envoy config's `resources`, send the complete array.
A `PUT` is a full replace, so any field it leaves out is reset.

**Unknown fields are refused.** Every request body (`POST`, `PUT`, `PATCH`,
and the `/admin` ones) may hold only the fields its schema lists; any
other field is refused with `400` and a message naming it, for example
`unknown field "workspace"`. That covers a field only a create sets (a
resource's `workspace` never changes), an admin setting sent in the
resource's own body, a misspelled name, and read-only fields copied from
a GET response — so build an update body from the fields you mean to set,
not from a GET response.

**User is the one exception to all of the above** — every mutation on
`user` (including `PATCH`) stays fully synchronous (`200`, no
`queueUuid`), and there's no `/users/{userName}/queue` endpoint at all.
See the `evtura-user` skill. `otel_config`'s global `/settings` and
`/snapshots` endpoints are also un-queued (no create/delete lifecycle to
queue) — only its workspace-scoped `/configs` follow the pattern above.

## How to craft a request and a plausible example response

The spec files intentionally have **no whole-body examples** — only
per-field `example:` values on individual schema properties. To produce
a real request or a plausible response:

1. Open the right file in `openapi/` for the domain (see the map above).
2. Find the `paths:` entry for the method + route you need.
3. Follow `requestBody` → `$ref` (often `#/components/schemas/<X>Post`
   or `<X>Put`) to the request schema; note which properties are listed
   under `required:` (not all fields are — e.g. Workspace creation has
   no required fields at all despite `name` being the obviously useful
   one).
4. Assemble a request body using each field's own `example:` value,
   respecting the schema's types and any `enum`/`x-oapi-codegen-extra-tags:
   validate` constraints you see nearby.
5. Follow the `responses.200` → `$ref` to the response schema. For
   `POST`/`PUT`, this is almost always the generic `Response` schema
   above (not the full resource) — the created/updated resource's fields
   are **not** echoed back; `GET` the resource afterward if you need
   them. For `GET`, it's the full resource schema (`allOf`-composed from
   a `*SystemGenerated` part and a `*UserProvidedPost` part) — build a
   plausible example response the same way, using each field's
   `example:` value.
6. State clearly when you're presenting a **constructed example** versus
   an **actual response from a real request** — don't blur the two.

## Worked example: create and read back a Workspace

Request (`workspaces.yaml`, `POST /workspaces` under base path
`/api/v1`):

```
POST /api/v1/workspaces
Authorization: Bearer <api-key>
Content-Type: application/json

{
  "name": "sales-main-web",
  "description": "Workspace for sales main website"
}
```

Example response — `POST` returns the generic `Response` schema, not the
full Workspace, and this create is queue-backed (see "Async queue &
PATCH" above):

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET /workspaces/{uuid}/queue/{queueUuid}` until `status: "done"`.
Reading it back (`GET /workspaces/{uuid}`) then returns the full resource —
an `allOf` of `WorkspaceSystemGenerated` (system fields) and
`WorkspaceUserProvidedPost` (the fields you sent):

```json
{
  "uuid": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "versionId": 411,
  "name": "sales-main-web",
  "description": "Workspace for sales main website",
  "createdAt": "2026-01-15T10:30:00Z",
  "updatedAt": "2026-01-15T10:30:00Z",
  "locked": false,
  "disabled": false,
  "isAdmin": false,
  "clusterSyncStatus": { "syncedToAllMembers": true, "details": [] }
}
```

`isAdmin` marks the single system-created admin workspace created at
cluster init — always `false` on a workspace you create yourself, and
this workspace can never be deleted.
