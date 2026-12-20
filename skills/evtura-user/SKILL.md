---
name: evtura-user
description: Create, read, update, delete Evtura users, manage their API keys, and grant RBAC roles/ACL entries via REST. Use when the user wants to create/list/update/delete an Evtura user, create or revoke an API key, grant a role (e.g. "give X full CRUD on certs"), or asks about the RBAC role catalog.
---

# Evtura user

This skill covers the `user` resource specifically. For what Evtura is,
the full resource dependency graph, REST auth conventions (base URL,
`Authorization: Bearer <api-key>` header, how to craft a request/response
from the spec), and versioning/status conventions, see the `evtura-overview`
skill.

**User is the one resource that doesn't follow the async queue pattern**
documented in `evtura-overview/reference/rest-api.md`'s "Async queue &
PATCH" section — every mutation here (`create`/`update`/`patch`/`delete`/
`update_admin`/`patch_admin`) is still **synchronous** (`200`, no
`queueUuid`), and there's no `.../queue` endpoint at all. `PATCH` exists
here too (RFC 7396 merge-patch), it's just not queued.

Not scoped to a workspace (like AI providers and global validation
workflows and subflows), and the only resource keyed by a human-chosen
name (`userName`) rather than a system UUID. Has no resource
dependencies at all.

## Fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `userName` | string (1-48 chars, `^[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*$`) | Yes | The user's identifier — used as the path parameter everywhere, not a `uuid`. Can't be changed; a name already taken is refused with `409`. |
| `firstName` / `lastName` / `email` | string | No | |

Creating a user grants **nothing** by default — roles/ACL must be set via
the admin sub-object separately (see below).

The built-in `admin` user can't be deleted, and its admin settings
(roles, ACL, `locked`, `disabled`) can't be changed: both are refused
with `403`. Deleting a locked user is refused with `423`.

## Dependency graph

- **References:** none.
- **Referenced by:** none.

## REST API

Base path `/api/v1` (spec: `openapi/user.yaml`, plus `openapi/common.yaml`
for shared schemas/params).

| Method | Path | Purpose |
|---|---|---|
| GET | `/users` | List |
| POST | `/users` | Create |
| GET | `/users/{userName}` | Get |
| PUT | `/users/{userName}` | Update |
| PATCH | `/users/{userName}` | RFC 7396 merge-patch — synchronous, no queue |
| DELETE | `/users/{userName}` | Delete |
| GET | `/users/{userName}/admin` | Get RBAC role/ACL grants |
| PUT | `/users/{userName}/admin` | Replace RBAC role/ACL grants |
| PATCH | `/users/{userName}/admin` | Merge-patch a subset of `roles`/`acl` — synchronous, no queue |
| GET | `/users/{userName}/api-keys` | List API keys — **bare array response, no pagination envelope** |
| POST | `/users/{userName}/api-keys` | Create an API key |
| DELETE | `/users/{userName}/api-keys/{apiKeyUuid}` | Revoke an API key |

Every request body may hold only the fields its schema lists; any other field,
such as a read-only field copied from a GET response (`versionId`,
`createdAt`), is refused with 400. Build an update body from the fields you
mean to set, not from a GET response.

### Who may manage API keys

- **Your own keys** (`{userName}` is the calling user): every user may
  list, create and revoke its own keys, whatever its roles. You may
  revoke any of your own keys, including the one making the request. A
  user holds at most 10 keys.
- **A new key** is returned only once, as `apiKey` in the create
  response; Evtura can't show it again. `expiresIn` is optional and must be a positive Go
  duration (`"720h"`, `"30m"`); zero or a negative value is refused with
  400. Leave it out for a key that never expires. `description` is
  optional, 1 to 128 characters, and the key list shows it.
- Listing the keys of a user that doesn't exist answers 404.
- **Another user's keys:** listing needs read access to users
  (`user-editor`, `user-manager` or above). Creating or revoking needs
  user-admin access: `user-admin-manager`, `all-resources-admin-manager`,
  or an ACL entry on `user-admin` with `post`/`delete`. A key acts with
  every permission of its user, so `user-manager` and
  `all-resources-manager` are refused (403).
- Only the admin user may create or revoke the admin user's keys. The
  admin user's last key that hasn't expired can't be revoked (400):
  create another admin key first.
- To cut a user off, disable or delete it: every one of its keys is then
  refused with 401. Locking a user freezes its record and its keys: no key
  can be created or revoked for it (423), but its existing keys keep
  working.

### Worked example

```
POST /api/v1/users
Authorization: Bearer <api-key>

{ "userName": "otto", "firstName": "Otto", "email": "otto@example.com" }
```

```json
{ "code": 200, "message": "Create successful", "versionID": 1 }
```

(No `uuid` in the response — `userName` is the identifier.)

Granting a role, e.g. full CRUD on Cert resources in one workspace —
**`workspace` (singular UUID) is gone**; every domain-scoped role now
requires a `workspaces` object instead:

```
PATCH /api/v1/users/otto/admin
Content-Type: application/merge-patch+json
{
  "roles": [
    {
      "role": "cert-manager",
      "workspaces": { "type": "selectedWorkspaces", "selected": ["018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6"] }
    }
  ]
}
```

Use `PATCH`, not `PUT`: a `PUT /admin` replaces every admin setting, so
one that sends only `roles` wipes the user's `acl` and sets `locked` and
`disabled` back to `false`. Even in a `PATCH`, `roles` is an array and
is replaced whole: to add a role, `GET /admin` first and send the
complete list, old entries and new.

`workspaces.type` is `selectedWorkspaces` (grant applies to exactly the
listed UUIDs, snapshotted at grant time) or `allWorkspaces` (a true
wildcard, including workspaces created later — omit `selected`
entirely in that case). `workspaces` is **required** for every
domain-scoped role (everything below except `user-*`, `workspace-*`,
`otel-settings-manager`, `mcp-server-user`) and
ignored for the unscoped ones. A grant entry with a single `workspace`
field instead is refused with 400.

AI providers, the global validation workflow definitions and subflows
(`/validation/workflow/...`) and users aren't checked against a single
workspace, so a domain-scoped role's `selectedWorkspaces` grant gives no
access to them: only an `allWorkspaces` grant does. Workspaces are read by
membership instead: any role grant or ACL entry in a workspace lets the
user list and read that workspace and its AI provider list (not change
it), and a role granted for `allWorkspaces` lets the user list and read
every workspace. So a user whose roles are all in one workspace finds its
UUID with `GET /workspaces`, which lists just that workspace. Grant the
`ai-provider-*` roles with `allWorkspaces`. A `validation-workflow-*`
grant with `selectedWorkspaces` covers the definitions, subflows and runs
of the listed workspaces under `/workspaces/validation/workflow/...`; the
global ones need `allWorkspaces`. An `all-resources-*` grant with
`selectedWorkspaces` covers certs, Envoy servers/nodes/configs, otel
configs and those workspace validation workflows in the listed
workspaces; with `allWorkspaces` it covers every type in its row below.

Every workspace UUID named in a grant — in a role's
`workspaces.selected`, or an `acl` entry's `workspace` — **must exist**;
otherwise the whole admin update is rejected with `400`. Create the
workspace first, then grant on it. When a workspace is deleted, grants
scoped to it are removed with it.

An `acl` entry's `workspace` must fit its resource: it is required for
`envoy-server`, `envoy-node`, `envoy-config`, `otel-config`, `cert` and
their `-admin` forms, and must be left out for `workspace`,
`workspace-admin`, `user`, `user-admin`, `otel-settings` and
`mcp`. An entry that doesn't fit, or an `acl` that lists the same
resource, workspace and action twice, is refused with `400` and nothing
is changed.

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the
`evtura-mcp-server` skill), the `user` tool does the
same thing as the REST endpoints above — operations `create`, `get`,
`list`, `update`, `patch`, `delete`, `get_admin`, `update_admin`,
`patch_admin`, `list_api_keys`, `create_api_key`, `delete_api_key`
(note: no `list_queue`/`get_queue` — User isn't queued, see above).
Call `tools/list` to confirm it's actually available before assuming
so; REST is the only path guaranteed to work everywhere.

## Role catalog (for `admin.roles[].role`)

Every resource now has three tiers: **`-editor`** (get + put only — no
create, delete, or admin access), **`-manager`** (full CRUD), and
**`-admin-manager`** (full CRUD + the resource's `/admin` sub-object).

| Role | Resource type | Scope | Grants |
|---|---|---|---|
| `user-editor` / `user-manager` / `user-admin-manager` | user | unscoped | get+put / full CRUD on users, but not other users' API keys / + admin (roles/acl/locked/disabled) and other users' API keys |
| `workspace-editor` / `workspace-manager` / `workspace-admin-manager` | workspace | unscoped | get+put / full CRUD / + admin |
| `envoy-server-editor` / `-manager` / `-admin-manager` | envoy/server | workspace | get+put / full CRUD / + admin |
| `envoy-node-editor` / `-manager` / `-admin-manager` | envoy/node | workspace | get+put / full CRUD / + admin |
| `envoy-config-editor` / `-manager` / `-admin-manager` | envoy/config | workspace | get+put / full CRUD / + admin |
| `otel-config-editor` / `-manager` / `-admin-manager` | otel/config | workspace | get+put / full CRUD / + admin |
| `cert-editor` / `-manager` / `-admin-manager` | cert | workspace | get+put / full CRUD / + admin |
| `ai-provider-editor` | ai/provider | workspace (`allWorkspaces` only) | get+put only — not `locked`/`disabled`/`sharing` |
| `ai-provider-manager` | ai/provider | workspace (`allWorkspaces` only) | full CRUD (create/update/patch/delete) — no admin access |
| `ai-provider-admin-manager` | ai/provider | workspace (`allWorkspaces` only) | full CRUD + `/admin` (`locked`/`disabled`/`sharing`) — see `evtura-ai-provider` |
| `ai-model-editor` / `ai-model-manager` | ai/model | workspace | grant no access: AI models are read and changed through their AI provider, so use the `ai-provider-*` roles |
| `validation-workflow-editor` | validation/workflow | workspace (global ones: `allWorkspaces` only) | get+put, and unusually also `post` — aborting a run (`POST /runs/abort`) and answering a question (`POST /runs/{uuid}/questions/{id}/answer`) are editor-level, and since `post` can't be scoped to just those sub-paths, editor incidentally also gets `POST /definitions` (create) |
| `validation-workflow-manager` | validation/workflow | workspace (global ones: `allWorkspaces` only) | full CRUD |
| `validation-workflow-admin-manager` | validation/workflow | workspace (global ones: `allWorkspaces` only) | full CRUD + `/admin` (`locked`/`disabled`/`appliesTo`\|`sharing`) — see `evtura-validation-workflow` |
| `otel-settings-manager` | otel/settings | unscoped | global settings of the Evtura OpenTelemetry module; no editor/admin-manager variant |
| `mcp-server-user` | mcp | unscoped | coarse gate on reaching the MCP endpoint at all — grants no resource permissions itself |
| `all-resources-editor` / `-manager` / `-admin-manager` | every type above except `otel/settings` and `mcp` | mixed | bundles every same-tier role above — certs, Envoy servers/nodes/configs, otel configs, AI providers, validation workflow definitions and subflows, users, workspaces (with `selectedWorkspaces`, only certs, Envoy servers/nodes/configs, otel configs and workspace validation workflows, in the listed workspaces). Does **not** cover `otel-settings-manager` or `mcp-server-user`; grant those explicitly |

Beyond roles, `admin.acl[]` grants a direct `(resourceType, action)`
pair without a full role, for narrower access — but its `resource` enum
still has no `ai/provider`, `ai/model`, or `validation/workflow`
entries, so those three resource types can only be granted via a full
role, never a narrow ACL.

## Access caveats

- `user-admin-manager`, and `all-resources-admin-manager` granted for
  `allWorkspaces`, can grant any role in any workspace to anyone,
  themselves included, and create keys for any user but `admin`. In
  effect they have access to every workspace: give them only to the
  people who run the platform.
- `user-*`, `workspace-*` and `otel-settings-manager` can't be limited to
  some workspaces; they apply to every workspace, including later ones.
- The built-in `admin` user's keys open all of Evtura: keep them for
  setup and emergencies, and give each person and tool its own user.

## Status fields

`clusterSyncStatus` only.

## Docs

When it helps, give the user the matching link; when you need detail
this skill doesn't have, fetch the page (WebFetch, or a web-fetch agent).

- https://evtura.ai/docs/reference/users — fields, `#api-keys`,
  `#admin-settings`, `#roles` and `#direct-grants-acl`.
- https://evtura.ai/docs/limitations/multi-tenancy-limits#access — roles
  that grant roles, global roles, the built-in `admin` user.
- https://evtura.ai/docs/reference/conventions#authentication — how keys
  are sent.
