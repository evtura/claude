---
name: evtura-envoy-node
description: Create, read, update, delete, and manage admin settings, xDS snapshot history, and Envoy admin API proxying for Evtura Envoy nodes (registered Envoy proxy instances) via REST. Use when the user wants to create/list/update/delete an Envoy node, inspect its xDS snapshot history, or asks about connection/snapshot-apply status.
---

# Evtura envoy node

This skill covers the `envoy_node` resource specifically. For what Evtura
is, the full resource dependency graph, RBAC roles, REST auth conventions
(base URL, `Authorization: Bearer <api-key>` header, how to craft a
request/response from the spec), and versioning/status conventions, see
the `evtura-overview` skill. For the async queue + `PATCH` pattern used
by the endpoints below, see `evtura-overview/reference/rest-api.md`'s
"Async queue & PATCH" section.

A single running Envoy proxy instance registered with Evtura.

## Fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `workspace` | string (UUID) | Yes | Immutable after creation. |
| `nodeId` | string (1-256 chars) | Yes | The xDS `node.id` this Envoy process presents in its bootstrap config. Unique within the workspace. Distinct from `uuid` (Evtura's own identifier). |
| `name` / `description` | string | No | For identification. |

There is no field referencing an Envoy server: a node's connection to a
specific server is established by configuring the running Envoy process
to dial that server's `address`/`port` directly, entirely outside this
API — see the `evtura-envoy-server` skill.

## Dependency graph

- **References:** Workspace, and optionally Cert.
- **Referenced by:** Envoy configs — a config's `publishTarget` names
  which node(s), by `uuid`, receive it.

## REST API

Base path `/api/v1/envoy` (spec: `openapi/envoy_node.yaml`, plus
`openapi/common.yaml` for shared schemas/params).

| Method | Path | Purpose |
|---|---|---|
| GET | `/nodes` | List |
| POST | `/nodes` | Create |
| GET | `/nodes/{uuid}` | Get |
| PUT | `/nodes/{uuid}` | Update |
| PATCH | `/nodes/{uuid}` | RFC 7396 merge-patch |
| DELETE | `/nodes/{uuid}` | Delete |
| GET | `/nodes/{uuid}/queue` | List queue entries |
| GET | `/nodes/{uuid}/queue/{queueUuid}` | Get queue entry status |
| GET | `/nodes/{uuid}/admin` | Get admin settings |
| PUT | `/nodes/{uuid}/admin` | Update admin settings |
| PATCH | `/nodes/{uuid}/admin` | Merge-patch admin settings |
| GET | `/nodes/{uuid}/snapshots` | List this node's xDS push history |
| GET | `/nodes/{uuid}/snapshots/{versionId}` | Get one historical snapshot |
| GET, POST | `/nodes/{uuid}/envoy-admin/*` | Proxy into this node's Envoy admin API (requires `envoyAdminApiProxy` enabled in the node's admin settings): GET to read, POST to change. Other methods aren't served. Optional `timeout` (1-30 seconds, default 5) is the proxy's own and isn't sent to the node; every other query parameter is passed on |

Every request body may hold only the fields its schema lists; any other field is
refused with 400. That includes `workspace` in a PUT or PATCH (a resource's
workspace never changes) and read-only fields copied from a GET response, such
as `uuid`, `versionId` or `disabled` (admin settings change through `/admin`).
Build an update body from the fields you mean to set, not from a GET response.

### Worked example

```
POST /api/v1/envoy/nodes
Authorization: Bearer <api-key>

{ "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6", "nodeId": "my-envoy-1" }
```

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-c9a1-7abc-9e3f-1a2b3c4d5e6f",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET /nodes/{uuid}/queue/{queueUuid}` until `status: "done"`, then
`GET` the node. Creating the node registration alone does not start or
configure an Envoy process — that process still needs to be pointed at
an Envoy server's address/port and told to present this `nodeId`,
separately from Evtura's API. Its bootstrap must use `api_type:
DELTA_GRPC`: Envoy servers refuse state-of-the-world xDS. Configs are
checked against Envoy 1.40's API, so an older Envoy may reject a field it
doesn't know (it shows in the config's `publishStatus`).

## The Envoy admin proxy

- **Who can use it:** reading (GET) needs `envoy-node-editor` or above in
  the node's own workspace; changes (POST) need `envoy-node-manager` or
  above. Workspaces that only publish to the node get no access. Turning
  the proxy on or changing its settings needs `envoy-node-admin-manager`.
- **Every admin path is forwarded.** On a node shared with other
  workspaces, reading shows their config and stats too, and a POST
  affects them too.
- A request to a disabled node, or with the proxy off, is refused with
  400. Each request waits at most 30 seconds: narrow a large
  `config_dump` with the admin interface's own query parameters.

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the
`evtura-mcp-server` skill), the `envoy_node` tool does
the same thing as the REST endpoints above — operations `create`, `get`,
`list`, `update`, `patch`, `delete`, `get_admin`, `update_admin`,
`patch_admin`, `list_queue`, `get_queue`,
`list_snapshots`, `get_snapshot`. Proxying into the node's Envoy admin API
isn't exposed as an MCP operation (REST-only). Call `tools/list` to
confirm the tool is actually available before assuming so; REST is the
only path guaranteed to work everywhere.

## Metrics

The `evtura_attributes_v1` processor identifies a node's metrics by its
listener and cluster version gauges (`listener_manager.lds.version`,
`cluster_manager.cds.version`). They carry the hash of a version string
evtura issues to that node alone and changes with every configuration
change and at least daily; the processor removes every version gauge from
the metrics it passes on.

- The proxy's OpenTelemetry stats sink must send to a TLS receiver: give
  its `opentelemetry_collector` cluster a TLS transport socket
  (`envoy.transport_sockets.tls`, an `UpstreamTlsContext` that trusts the
  receiver's certificate).
- Whoever can read the node's admin interface (`/stats`,
  `/stats/prometheus`), directly or through evtura's admin proxy, can read
  its current value: treat admin access as access to the node's metrics
  credential.

## Admin settings

`locked`, `disabled`, `sharing` (this is what lets an Envoy config in
another workspace target this node), plus node-specific extras. `locked`
and `disabled` are optional and default to false: an admin PUT that
leaves one out sets it to false, and an admin PATCH that leaves it out
keeps its value. The extras:
`snapshot` (which snapshot version the node is served, below),
`preserveConfigStatPrefixes`, and `envoyAdminApiProxy`
(enable/configure proxying to this node's Envoy admin API — `address`,
`port`, `tls` required once `enabled` is true). Its `tls.certKey` needs a
Cert with a key pair and each `tls.rootCAs` entry a Cert with a CA chain,
even with `skipAllVerification`; with the proxy enabled and not
`insecure`, a Cert of the wrong kind fails the admin change when it's
applied, naming the Cert and the field. `tls.rootCAs` is required unless
`insecure` or `skipAllVerification` is true. An insecure proxy uses no
Cert, so `tls.certKey` and `tls.rootCAs` are refused with 400 when
`insecure` is true. A PATCH merges into the stored `tls`, so switching a
proxy to insecure sets them to null in the same request:
`{"envoyAdminApiProxy": {"tls": {"insecure": true, "certKey": null, "rootCAs": null}}}`.
A proxy that is removed, off or insecure, or on a disabled node, holds no
reference to its Certs, so they can be deleted; turning it back on checks
them again.

`preserveConfigStatPrefixes` (default false) serves configs with their
stat prefixes, virtual host names and cluster stat names as written,
instead of the unique names Evtura gives them; configs that use the same
name then share one counter. It's allowed only while the node's sharing
is `none` or `selfWorkspaceOnly` and every config in its served snapshot
is in the node's workspace.

`snapshot` is `{"mode": "latest"}` (the default, also what an omitted
`snapshot` means) or `{"mode": "specified", "version": <versionId>}`.
`latest` serves the node's newest snapshot version. A snapshot version
only exists once it passed validation: each Envoy config change is queued
per node, validated first (a change no workflow applies to passes at
once), and committed on all its nodes together. `specified` pins any of
this node's versions. A node never moves back to an older snapshot on its
own, even when the proxy rejects the new one: to roll back, pin a
known-good version, and unpin once a fix is published. To
unpin with a merge-patch, send `{"snapshot": null}` — patching only
`{"snapshot": {"mode": "latest"}}` keeps the old `version` and is refused.
The node's `servedSnapshotVersion` is the version it is served now; it is
absent while the node is disabled or being deleted, since such a node is
served nothing. See
the `evtura-envoy-snapshot` skill for what a version contains and how a
change is validated, and the node's snapshot queue below.

`disabledReason` (read-only) says why the system, not an admin, disabled
the node. A node an Envoy proxy registers by connecting with an unknown
node ID is created disabled with the reason "Awaiting validation" while
the validation workflows for new nodes run; it is enabled if they pass and
stays disabled, with the failure as the reason, if not. An admin update
made before they finish decides the node instead.

## Status fields

`clusterSyncStatus`, `connectionStatus` (is the physical Envoy proxy
connected), `snapshotApplyStatus` (did the latest xDS snapshot apply
cleanly), plus a further `configStatus` breakdown on each entry from
`list_snapshots`/`get_snapshot`. Committed snapshot versions carry no
validation fields: every one passed. Queue `status` (on `GET
.../queue[/...]`) is the 8-value variant, including `waiting`: the change
is held by a validation workflow, and `statusMessage` shows its progress.

`statsSinkWarnings` (on `GET /nodes/{uuid}` only, not in the list, and
absent when there is nothing to report) lists problems with the node's
OpenTelemetry stats sink that stop its metrics being attributed to
configs and workspaces, one entry per kind: `code` (`tags_not_emitted`:
set `emit_tags_as_attributes: true`; `names_not_tag_extracted`: set
`use_tag_extracted_name: true`; `sink_prefix_set`: remove the sink's
`prefix`), `message` with the fix, and `lastSeenAt`. A warning clears on
its own within 15 minutes of the sink being fixed. Check it first when a
node's metrics don't reach a workspace's dashboards.

## Snapshot queue

`GET /nodes/{uuid}/snapshots/queue` (MCP `list_snapshot_queue`) lists the
node's snapshot changes, newest first: one item per Envoy config change
that publishes to or removes from the node, with `ticket`, `configUuid`
and `configVersionId` (the config change and the version it created),
`ops`, `status` (`queued`,
`validating`, `passed`, `failed`, `error`, `aborted`, `committed`,
`discarded`), `statusMessage` and the config change's `queueUuid`. The
node builds and validates one item at a time, oldest first. An item whose
validation run waits for an answer holds the node and the items behind it
until the question is answered or the item is discarded, other teams'
changes included.
`DELETE /nodes/{uuid}/snapshots/queue/{ticket}` (MCP
`discard_snapshot_queue_item`, node admin) discards that item's whole
config change on every node it targets, frees the node, and fails the
config change (fix the cause and publish again: it is queued afresh); a committed or finished item answers 409. Finished items
are kept for seven days.

`ops` lists what the item does to the node, in order, validated and
committed together: each is `{configUuid, configVersionId, op}`, with `op`
`set` (put that config version into the snapshot) or `remove` (take the
config out). A change to one config has one operation. A config with
attached configs moves with them: added to or removed from a node with
all of them in one item. An attached config that is left out on a node,
or comes back, moves with the change that caused it.

## Attached configs in a node's snapshot

Attached configs (see the `evtura-envoy-config` skill) never target a
node themselves; they reach it through their parent. In a snapshot's
`configs` (`get_snapshot`, and the queued snapshot a node's validation
workflows read) each entry has `kind`, and an attached config also has
`parent` and `attachment`: `accepted` (merged into its parent here) or
`conflicting` (left out on this node, with the `reason`; such an entry has
no `config` or `versionId`), plus warnings about its routes that an
earlier route of another config hides. A parent with attached configs on
the node gains `warnings` (its own routes reordered) and `merged`: the
route configurations and listeners attaching changed, whole and as Envoy
receives them, every virtual host, route and generated filter chain
tagged with its `owner` config. See the `evtura-envoy-snapshot` skill.

## Validation workflows

A queued envoy node create, update, delete or admin update runs every
matching validation workflow (resource type `envoy/node`) before it
commits. When a stage patches the queued node with `PatchQueuedResource`:

- A create's `workspace` and `nodeId` cannot change: `nodeId` is the
  identity the proxy presents. Change `name` and `description` only; to
  refuse the `nodeId`, reject the change instead.
- An admin change may change sharing, the admin-API proxy and the snapshot
  pin, checked like the admin API: a pin must exist and belong to the node.
- A patch must leave the body a JSON object; deletes cannot be patched.
  Otherwise the tool returns `invalid_patch` and saves nothing.
- The node enforces some rules itself, so a workflow need not: a connected
  node, or one an enabled envoy config publishes to, cannot be deleted. A
  disabled config doesn't stop the delete; the node is removed from that
  config's `publishTarget` once deleted.
- A node that an Envoy proxy registers by connecting is validated as a
  create: it waits disabled ("Awaiting validation") until the workflows
  decide.
- A definition that matches `admin_update_queued` also holds snapshot pins,
  including rollbacks to an older version.

## Docs

Give the user the matching link when it helps, and fetch the page
(WebFetch, or a web-fetch agent) when you need detail this skill doesn't
have:

- https://evtura.ai/docs/reference/envoy-nodes: [snapshots](https://evtura.ai/docs/reference/envoy-nodes#snapshots), [following a change through the queue](https://evtura.ai/docs/reference/envoy-nodes#following-a-change-through-the-queue), [the admin interface](https://evtura.ai/docs/reference/envoy-nodes#reaching-the-envoy-admin-interface), [nodes that register themselves](https://evtura.ai/docs/reference/envoy-nodes#nodes-that-register-themselves), [status](https://evtura.ai/docs/reference/envoy-nodes#status)
- https://evtura.ai/docs/features/envoy#the-envoy-admin-interface: who can use the admin proxy
- https://evtura.ai/docs/limitations/envoy-limits: [incremental xDS only](https://evtura.ai/docs/limitations/envoy-limits#incremental-xds-only), [Envoy 1.40](https://evtura.ai/docs/limitations/envoy-limits#configs-are-checked-against-envoy-140), [snapshots](https://evtura.ai/docs/limitations/envoy-limits#snapshots), [the admin interface](https://evtura.ai/docs/limitations/envoy-limits#the-envoy-admin-interface)
- https://evtura.ai/docs/limitations/multi-tenancy-limits#the-admin-interface-on-a-shared-node: admin access on a shared node
