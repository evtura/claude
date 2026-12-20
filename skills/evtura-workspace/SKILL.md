---
name: evtura-workspace
description: Create, read, update, delete, and manage admin settings for Evtura workspaces via REST. Workspaces are Evtura's top-level container — every other resource except users, AI providers and global validation workflows and subflows belongs to exactly one. Use when the user wants to create/list/update/delete an Evtura workspace, or asks about workspace fields or its role as the root of the resource dependency graph.
---

# Evtura workspace

This skill covers the `workspace` resource specifically. For what Evtura
is, the full resource dependency graph, RBAC roles, REST auth conventions
(base URL, `Authorization: Bearer <api-key>` header, how to craft a
request/response from the spec), and versioning/status conventions, see
the `evtura-overview` skill. For the async queue + `PATCH` pattern used
by the endpoints below, see `evtura-overview/reference/rest-api.md`'s
"Async queue & PATCH" section.

The top-level container. Every other resource except User, AI provider
and global workflow definitions and subflows belongs to exactly one
workspace, set at creation and immutable afterwards. Two workspaces may
share a name.

## Fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string (1-128 chars) | No (spec has no `required` list at all) | |
| `description` | string (1-256 chars) | No | |

Read-only, system-generated: `uuid`, `versionId`, `createdAt`,
`updatedAt`, `locked`, `disabled`, `isAdmin` (marks the single
system-created admin workspace created at cluster init — always `false`
on a workspace you create; that one workspace can never be deleted),
`clusterSyncStatus`.

## Dependency graph

- **References:** none.
- **Referenced by:** every other resource type, implicitly, via their
  mandatory `workspace` field.

## REST API

Base path `/api/v1` (spec: `openapi/workspaces.yaml`, plus
`openapi/common.yaml` for shared schemas/params).

| Method | Path | Purpose |
|---|---|---|
| GET | `/workspaces` | List |
| POST | `/workspaces` | Create |
| GET | `/workspaces/{uuid}` | Get |
| PUT | `/workspaces/{uuid}` | Update |
| PATCH | `/workspaces/{uuid}` | RFC 7396 merge-patch |
| DELETE | `/workspaces/{uuid}` | Delete |
| GET | `/workspaces/{uuid}/queue` | List queue entries |
| GET | `/workspaces/{uuid}/queue/{queueUuid}` | Get queue entry status |
| GET | `/workspaces/{uuid}/admin` | Get admin settings |
| PUT | `/workspaces/{uuid}/admin` | Update admin settings |
| PATCH | `/workspaces/{uuid}/admin` | Merge-patch admin settings |
| GET | `/workspaces/{uuid}/ai-providers` | Discovery: list AI providers visible to this workspace via sharing — see the `evtura-ai-provider` skill |

Every request body may hold only the fields its schema lists; any other field,
such as a read-only field copied from a GET response (`versionId`,
`createdAt`), is refused with 400. Build an update body from the fields you
mean to set, not from a GET response.

### Who can see a workspace

`GET /workspaces` answers every authenticated user, listing only the
workspaces that user may read; `total` and paging count only those.

- Every workspace: the `workspace-editor`, `workspace-manager` and
  `workspace-admin-manager` roles, an ACL entry for `get` on `workspace`,
  or any role granted for `allWorkspaces`.
- Otherwise, the workspaces the user holds a role grant or ACL entry in,
  possibly none.

`GET /workspaces/{uuid}` and `GET /workspaces/{uuid}/ai-providers` follow
the same rule: any other workspace is refused with 403 `forbidden`, whether
or not it exists. Everything else (create, update, patch, delete, the admin
settings and the queue) needs a `workspace-*` role or a matching ACL entry.
A user with roles in one workspace therefore finds that workspace's UUID
with a plain `GET /workspaces`.

### Worked example

```
POST /api/v1/workspaces
Authorization: Bearer <api-key>

{ "name": "sales-main-web", "description": "Workspace for sales main website" }
```

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET /workspaces/{uuid}/queue/{queueUuid}` until `status: "done"`,
then `GET /workspaces/{uuid}` afterward returns the full resource — an `allOf`
of `WorkspaceSystemGenerated` (system fields) and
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

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the
`evtura-mcp-server` skill), the `workspace` tool does the
same thing as the REST endpoints above — operations `create`, `get`,
`list`, `update`, `patch`, `delete`, `get_admin`, `update_admin`,
`patch_admin`, `list_queue`, `get_queue`. Call `tools/list`
to confirm it's actually available before assuming so; REST is the only
path guaranteed to work everywhere.

## Admin settings

`locked`, `disabled` (both optional, default `false`; a `PUT .../admin`
that leaves one out sets it to `false`, a `PATCH` keeps it) — **no
`sharing`** (nothing references a
Workspace via the sharing mechanism; every resource's `workspace` field is
a separate mandatory relationship, not a shareable one). Also carries
resource-type restriction knobs an admin can use to lock down what may
be created inside this workspace:

| Field | Type | Notes |
|---|---|---|
| `allowAllResourceTypes` | boolean, default `true` | When true, every creatable resource type may be created here and `allowedResourceTypes` is ignored. |
| `allowedResourceTypes` | array of `cert`\|`envoy/server`\|`envoy/node`\|`envoy/config`\|`otel/config`\|`validation/workflow`\|`validation/subflow` | Only consulted when `allowAllResourceTypes` is `false`. Creating a type not listed is refused with 403; updates and deletes aren't restricted. `validation/workflow` and `validation/subflow` are workspace-scoped workflow definitions and subflows (global ones are never restricted). An empty array is valid and means nothing may be created — a deliberate full lockdown. |
| `allowAllXdsResourceTypes` | boolean, default `true` | Same idea, scoped to which xDS resource types may appear in an Envoy config's `resources[]` in this workspace. |
| `allowedXdsResourceTypes` | array (Envoy xDS type strings + `evtura.v1.Secret.Cert`, `evtura.v1.RouteSet`, `evtura.v1.VirtualHostTls`) | Only consulted when `allowAllXdsResourceTypes` is `false`. |
| `allowAllOtelComponentTypes` | boolean, default `true` | Same idea, scoped to which Otel component types may be used in this workspace. |
| `allowedOtelComponentTypes` | array of `receiver`\|`processor`\|`exporter`\|`connector`\|`extension`\|`servicePipeline` | Only consulted when `allowAllOtelComponentTypes` is `false`. |

`disabled` isn't supported for workspaces: changing it is refused with
`501`. The allowed-types lists are checked only on create.

`PUT`/`PATCH .../admin` are queue-backed like every other mutation here.
A `PUT .../admin` replaces every setting above, so use `PATCH` to change
one.

## Deleting a workspace

A workspace delete is refused while resources in it remain (Envoy
servers, nodes and configs, otel configs, certs, workflow definitions and
subflows): delete them first. It is also refused while any of the
workspace's workflow runs is still `pending`, `processing` or `paused`;
the message names the runs. Wait for them to finish, abort them, or
delete with the `forceDelete=true` query parameter
(`DELETE /workspaces/{uuid}?forceDelete=true`), which aborts them. The workspace's
finished workflow runs, and their questions, are deleted with it.

## Status fields

`clusterSyncStatus` only. Queue `status` (on `GET .../queue[/...]`) is
the 7-value variant — `pending`/`processing`/`done`/`failed`/`error`/
`aborted`/`superseded`, no `waiting` (a workspace change is never held
by a validation workflow).

## Docs

When it helps, give the user the matching link; when you need detail
this skill doesn't have, fetch the page (WebFetch, or a web-fetch agent).

- https://evtura.ai/docs/reference/workspaces — fields, admin settings
  (`#admin-settings`), endpoints and permissions.
- https://evtura.ai/docs/reference/users#roles — which roles see which
  workspaces.
- https://evtura.ai/docs/features/multi-tenancy#workspaces — workspaces
  as the unit of multi-tenancy.
