---
name: evtura-envoy-server
description: Create, read, update, delete, and manage admin settings for Evtura Envoy servers (the ADS/xDS endpoint Envoy proxy processes connect to) via REST. Use when the user wants to create/list/update/delete an Envoy server, or asks about its address/port/TLS/access-key fields or sync/runtime status.
---

# Evtura envoy server

This skill covers the `envoy_server` resource specifically. For what
Evtura is, the full resource dependency graph, RBAC roles, REST auth
conventions (base URL, `Authorization: Bearer <api-key>` header, how to
craft a request/response from the spec), and versioning/status
conventions, see the `evtura-overview` skill. For the async queue +
`PATCH` pattern used by the endpoints below, see
`evtura-overview/reference/rest-api.md`'s "Async queue & PATCH" section.

The ADS (Aggregated Discovery Service / xDS) endpoint — the network
address Envoy proxy processes ("Envoy nodes") connect to in order to
receive their configuration.

## Fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `workspace` | string (UUID) | Yes | Immutable after creation. |
| `address` | string (IP) | Yes | Address the ADS gRPC listener binds to on every cluster member. |
| `port` | integer (1024-65535) | Yes | Port the ADS gRPC listener binds to. Can't overlap another enabled server's, in any workspace, and must be one the deployment exposes; see "Ports" below. |
| `tls` | object | Yes | `{"insecure": true}` for a quick/dev setup, or a cert-backed `TLSServerConfig` referencing Certs shared with this workspace (its own, or ones whose sharing admits it). `certKey` needs a Cert with a key pair (`cert` and `key`), and each `clientCAs` entry a Cert with a CA chain (`caCertChain`); `clientCAs` holds 1-5 Certs and is required when `clientAuthType` is `verifyClientCertIfGiven` or `verifyClientCert`; a Cert of the wrong kind fails a change that leaves the server enabled, naming the Cert and the field. With `insecure` true, `certKey`, `clientAuthType` and `clientCAs` are refused with 400; since a PATCH merges into the stored `tls`, switching a server to insecure sets them to null: `{"tls": {"insecure": true, "certKey": null, "clientAuthType": null, "clientCAs": null}}`. |
| `accessKeys` | []string (max 10, 1-128 chars each) | Unless `disableAccessKeyCheck` is true | At least one key is required unless `disableAccessKeyCheck` is true; a create or update with neither is refused with 400. Shared-secret tokens a connecting node must present at least one of, unless `disableAccessKeyCheck` is true. Checked when a node connects and on its later requests, which a connected node makes only after a config change is pushed to it: removing a key, or turning the check back on, cuts off a connected node that no longer passes only with the next config change pushed to it. |
| `disableAccessKeyCheck` | boolean | No | Skip the access-key check entirely, accepting any node that can reach the server. Keep the check on, with TLS, beyond a local trial. |
| `name` / `description` | string | No | For identification. |

## Ports

Every cluster member binds an enabled server's `address` and `port`, so two
enabled servers, in any workspace, can't overlap on one port: the same
address, or `0.0.0.0` or `::` against any address (they bind every
address). A create, a change of `address` or `port`, or enabling a disabled
server (`disabled: false` in its admin settings) that would overlap is
refused with **409**, naming the port. The other server is named only when
it's in the same workspace. A disabled server holds no port, so another
server may take it; enabling the first one again is then refused until the
port is free.

A deployment may limit the ports it exposes for envoy servers (on
Kubernetes, the ports of its Envoy Service). A port outside them is refused
with **400**, and the message lists the ports to use. Pick a port from that
list rather than guessing.

Envoy servers serve incremental (delta) xDS over ADS only: a proxy that
asks for state-of-the-world is refused, so each proxy's bootstrap needs
`api_type: DELTA_GRPC`.

To rotate an access key, add the new key, move the proxies to it, then
remove the old one.

A member that can't bind because something else (another process) holds
the address reports `error` in `runtimeStatus` and keeps retrying; it binds
once the address is free, with no change to the server.

## Dependency graph

- **References:** Workspace, and optionally Cert (for TLS material).
- **Referenced by:** nothing. No other resource holds a foreign-key
  reference to an Envoy server — a node's connection to a specific server
  is made by configuring the Envoy process to dial this server's
  `address`/`port` directly, entirely outside Evtura's data model.

## REST API

Base path `/api/v1/envoy` (spec: `openapi/envoy_server.yaml`, plus
`openapi/common.yaml` for shared schemas/params).

| Method | Path | Purpose |
|---|---|---|
| GET | `/servers` | List |
| POST | `/servers` | Create |
| GET | `/servers/{uuid}` | Get |
| PUT | `/servers/{uuid}` | Update |
| PATCH | `/servers/{uuid}` | RFC 7396 merge-patch |
| DELETE | `/servers/{uuid}` | Delete |
| GET | `/servers/{uuid}/queue` | List queue entries |
| GET | `/servers/{uuid}/queue/{queueUuid}` | Get queue entry status |
| GET | `/servers/{uuid}/admin` | Get admin settings |
| PUT | `/servers/{uuid}/admin` | Update admin settings |
| PATCH | `/servers/{uuid}/admin` | Merge-patch admin settings |

Every request body may hold only the fields its schema lists; any other field is
refused with 400. That includes `workspace` in a PUT or PATCH (a resource's
workspace never changes) and read-only fields copied from a GET response, such
as `uuid`, `versionId` or `disabled` (admin settings change through `/admin`).
Build an update body from the fields you mean to set, not from a GET response.

### Worked example

```
POST /api/v1/envoy/servers
Authorization: Bearer <api-key>

{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "address": "0.0.0.0",
  "port": 18000,
  "tls": { "insecure": true },
  "accessKeys": ["<a-shared-secret>"]
}
```

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-b3d4-7e55-9c6a-8f6d0c4e3a27",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET /servers/{uuid}/queue/{queueUuid}` until `status: "done"`,
then `GET` the server.

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the
`evtura-mcp-server` skill), the `envoy_server` tool does
the same thing as the REST endpoints above — operations `create`, `get`,
`list`, `update`, `patch`, `delete`, `get_admin`, `update_admin`,
`patch_admin`, `list_queue`, `get_queue`. Call `tools/list`
to confirm it's actually available before assuming so; REST is the only
path guaranteed to work everywhere.

## Admin settings

`locked`, `disabled` only — **no `sharing`**, since nothing references an
Envoy server for there to be anything to share. Both are optional and
default to false: an admin PUT that leaves one out sets it to false, and
an admin PATCH that leaves it out keeps its value.

Disabling a server stops its listener on every member and disconnects
every proxy connected through it; it's allowed while proxies are
connected. Envoy keeps serving its last configuration but gets no updates
until the server is enabled again, when the proxies reconnect on their own
and get their node's current configuration.

A delete fails while the server is enabled and any proxy is connected
through it, with or without `forceDelete`; the queue entry's
`statusMessage` names the connected nodes. Stop those proxies, or disable
the server first: connected proxies never block a disabled server's
delete.

## Status fields

`clusterSyncStatus` (has the config replicated) and `runtimeStatus` (is
the ADS gRPC listener actually up on each member). Queue `status` (on
`GET .../queue[/...]`) is the 8-value variant, including `waiting`: the
change is held by a validation workflow (see the
`evtura-validation-workflow` skill) and `statusMessage` shows the
workflow's progress. A change the workflow rejects ends `failed` with
the workflow's reason.

## Validation workflows

A queued envoy server create, update, delete or admin update runs every
matching validation workflow (resource type `envoy/server`) before it
commits. Wherever a run sees a server - `GetResources`,
`GetQueuedResource`, or a request or patch body inlined in a stage's
prompt - each of its `accessKeys` reads `[redacted]`, so the run sees how
many keys are set but never their values. An envoy node's `accessKeysUsed`
(the keys it presented to its server) reads the same way.
`disableAccessKeyCheck` is shown as it is.

A run's `PatchQueuedResource` can't set or remove `accessKeys`: a patch
that changes them in any way, including writing back `[redacted]`,
returns `invalid_patch` and saves nothing. Leave `accessKeys` out of the
patch to keep the keys as sent.

## Docs

Give the user the matching link when it helps, and fetch the page
(WebFetch, or a web-fetch agent) when you need detail this skill doesn't
have:

- https://evtura.ai/docs/reference/envoy-servers: [fields](https://evtura.ai/docs/reference/envoy-servers#fields), [TLS](https://evtura.ai/docs/reference/envoy-servers#tls), [status](https://evtura.ai/docs/reference/envoy-servers#status)
- https://evtura.ai/docs/features/envoy#envoy-servers: how servers fit in
- https://evtura.ai/docs/limitations/envoy-limits#envoy-servers: ports and access keys; [incremental xDS only](https://evtura.ai/docs/limitations/envoy-limits#incremental-xds-only)
