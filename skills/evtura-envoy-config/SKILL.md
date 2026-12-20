---
name: evtura-envoy-config
description: Create, read, update, delete, and manage admin settings/publish status for Evtura Envoy configs (bundles of xDS resources published to Envoy nodes) via REST, including attached configs (route attachment) - route sets (evtura.v1.RouteSet), virtual hosts and per-virtual-host HTTPS (evtura.v1.VirtualHostTls) that one workspace attaches to another workspace's listener. Use when the user wants to create/list/update/delete an Envoy config, publish Envoy xDS resources (listeners, clusters, routes, secrets) to nodes, let several teams share one listener or domain, or asks about publish/resource status, name clashes or blocked resources.
---

# Evtura envoy config

This skill covers the `envoy_config` resource specifically. For what
Evtura is, the full resource dependency graph, RBAC roles, REST auth
conventions (base URL, `Authorization: Bearer <api-key>` header, how to
craft a request/response from the spec), and versioning/status
conventions, see the `evtura-overview` skill. For the async queue + `PATCH` pattern used
by the endpoints below, see `evtura-overview/reference/rest-api.md`'s
"Async queue & PATCH" section.

A bundle of xDS resources (listeners, routes, clusters, endpoints,
secrets, etc.) published to specific Envoy nodes. Evtura's most
structurally complex resource — there's no single fixed shape, since
`resources[]` holds arbitrary Envoy protobuf JSON validated against real
Envoy schemas when the change is applied.

## Fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `workspace` | string (UUID) | Yes | Immutable after creation. |
| `kind` | `direct` \| `attached` | No (default `direct`) | Fixed after create. `attached`: see "Attached configs" below. |
| `parent` | string (UUID) | For `attached` only | The direct config an attached config attaches to. Not allowed on a direct config. Fixed after create. |
| `publishTarget` | object | For `direct` only | `{"targetType": "nodes", "nodes": ["<node-uuid>", ...]}`. Not allowed on an attached config, which goes wherever its parent goes. `targetType` currently only accepts `"nodes"` (up to 25) — `"workspace"` is defined in the schema for a planned future feature but rejected by the API today. |
| `resources` | array | Yes (min 1 entry) | Each is `{"type": "<envoy protobuf type>", "data": {...}}`. |
| `name` / `description` | string | No | For identification. |

### `resources[].type` values

- `envoy.config.listener.v3.Listener`
- `envoy.config.route.v3.RouteConfiguration`
- `envoy.config.route.v3.ScopedRouteConfiguration`
- `envoy.config.route.v3.VirtualHost`
- `envoy.config.cluster.v3.Cluster`
- `envoy.config.endpoint.v3.ClusterLoadAssignment`
- `envoy.extensions.transport_sockets.tls.v3.Secret`
- `envoy.service.runtime.v3.Runtime`
- `evtura.v1.Secret.Cert` — not a real Envoy protobuf; an Evtura-only
  reference to an existing Cert (`data` is `{uuid, name, usage}`, where
  `usage` is `tlsCertificate` or `validationContext`). Resolved into a
  real `envoy.extensions.transport_sockets.tls.v3.Secret` only when
  building the node's snapshot — reading the config back never exposes
  resolved key material.
- `evtura.v1.RouteSet` — Evtura-only, attached configs only: routes for a
  virtual host of the parent (`data` is `{name, parentVirtualHost,
  routes}`).
- `evtura.v1.VirtualHostTls` — Evtura-only, attached configs only: a
  virtual host's own HTTPS on the parent's listener (`data` is
  `{virtualHost, downstreamTlsContext}`).

A workspace's admin setting `allowedXdsResourceTypes` can restrict which
of these types its configs may use (see the `evtura-workspace` skill). It
is checked only when a config is created, not on updates: refuse a type
in a global workflow on Envoy configs to cover updates too.

Evtura serves only these types. Filter settings fetched on their own
(ECDS, `config_discovery`) and endpoints fetched in collections (LEDS,
`leds_cluster_locality_config`) are never served: put the filter's
settings in its `typed_config`, and list endpoints in a
`ClusterLoadAssignment`.

**When things are checked.** When the request arrives: the body's shape
(400), the workspace's allowed types (403), a locked workspace (423), and
that each target node exists and is shared with the config's workspace
(400). Everything else is checked when the change is applied, and a
problem ends the queue entry `failed` (the POST itself still returns
202), so always poll the queue entry:

- each `data` must be valid for its type under Envoy's own rules (its
  real protobuf schema and validation rules);
- no string anywhere in `data`, map keys included, may have the form
  `<uuid>_<hex>`: Evtura uses that form for the stat names it assigns;
- the name, listener-address and virtual-host rules below;
- references to other configs' resources resolve (below), and an update
  that removes a name another config still uses is refused.

For help constructing a specific `data` payload (required fields, common
variations, validation gotchas per resource type), see the
`crafting-envoy-xds` skill.

## Names, listener addresses and virtual hosts

Envoy keeps one resource per type and name, so names must not clash:

- **Within a config,** two resources of the same type can't have the same
  name, and two listeners can't listen on the same address.
- **On a node,** a name belongs to one config. A config is refused (409)
  when another config on one of its nodes already has a listener, route
  configuration, scoped route configuration, top-level virtual host,
  cluster, cluster load assignment (for the same cluster), secret or
  runtime of that name, or a listener on the same protocol, address and
  port (`tcp/0.0.0.0:443`). TCP and UDP listeners can share a port, and so
  can a listener on `0.0.0.0` and one on a specific address. The first
  config to use a name keeps it, so teams publishing to the same nodes
  should agree names and addresses, for example a prefix per team.
- **A top-level `VirtualHost`** (a resource of its own, not inside a route
  configuration) is named `<route configuration>/<name>`, for a
  `RouteConfiguration` in the same config (or, in an attached config, in
  the parent).
- **How a top-level virtual host reaches Envoy depends on its route
  configuration.** Without `vhds`, Evtura adds it to the route
  configuration's `virtual_hosts`, after the ones written inline, ordered
  by name: any name after the prefix, several domains and wildcards work.
  With `vhds`, it is served on its own when Envoy asks for it.
- **When that route configuration has `vhds`,** Envoy requests virtual
  hosts on demand by the request's host, as `<route configuration>/<host>`,
  and only a virtual host of exactly that name is found. So its name must
  be `<route configuration>/<host>` and its `domains` exactly `[<host>]`,
  with `<host>` a lowercase host name, no wildcard, and an optional
  `:<port>`. Envoy asks with the port the client sent, so set
  `strip_any_host_port` on the connection manager to serve
  `www.example.com:8443` from the `www.example.com` virtual host.
- **A domain appears once per route configuration,** counting its own
  virtual hosts and the top-level ones for it, compared
  case-insensitively.

## References to other configs and stat names

A resource of another config can be used by name when it's on every
target node and that config's sharing admits this config's workspace.
Evtura reads route clusters (weighted clusters and mirroring included),
the route configurations and scoped route configurations an HTTP
connection manager uses, the clusters of the `ext_authz` and `jwt_authn`
filters and gRPC access logs, aggregate cluster members, and TLS
certificates and validation contexts. Other references, such as a TCP
proxy's or a rate limit filter's cluster, aren't checked: a missing one
shows only when the proxy rejects the resource, in `publishStatus`.
Clusters chosen at request time (`cluster_header`, cluster specifier
plugins) aren't checked against sharing either.

Evtura serves each config's stat prefixes, virtual host names and
cluster stat names under unique names of its own, so Envoy's stats use
those, not the names written (a node's `preserveConfigStatPrefixes`
keeps them; see the `evtura-envoy-node` skill). Read metrics through the
OpenTelemetry module, which attributes them to configs; in access logs,
`%UPSTREAM_CLUSTER_RAW%` gives a cluster's own name.

## Attached configs

Several workspaces can serve routes on one listener and one domain. The
owner of the listener writes a normal direct config (the **parent**) and
shares it with the other workspaces. Each of them writes an **attached**
config: `kind: "attached"`, `parent: <parent uuid>`, no `publishTarget`.
It goes wherever the parent goes, and Evtura merges it into the parent on
each node, so the attaching workspaces need no access to the nodes.

An attached config holds route sets (`evtura.v1.RouteSet`) for the
parent's top-level virtual hosts, virtual hosts for the parent's
top-level route configurations, optionally their own HTTPS
(`evtura.v1.VirtualHostTls`), and the clusters, endpoints, secrets and
cert references they use, private to it. It can't hold listeners, route
configurations, scoped route configurations or runtimes. Its sharing is
always `none`.

Key rules, in brief:

- Once a route set is attached to a virtual host, **all its routes are
  sorted** (exact path, then longer prefixes, then templates, regexes,
  and the catch-all last; ties go to the older attachment), not kept in
  the order written.
- Attached routes may configure only the HTTP filters the attach point
  lists in `metadata.filter_metadata.evtura.configurableHttpFilters`.
- The owner can't break an attachment: a parent update that would remove
  an attach point, narrow sharing past an attached workspace, delete or
  disable the parent, and so on, is refused, naming the attached configs.
- An attached config whose names clash, or whose references don't
  resolve, on one of the parent's nodes is left out on that node only,
  and comes back by itself once the clash is gone.
- Overlapping routes (a more specific path, a broad regex, a wildcard
  domain) can take traffic from the parent's or another team's routes.
  Evtura only warns about routes that can never match.
- The parent's workspace reviews every attachment with its validation
  workflows (operations `attach_create_queued`, `attach_update_queued`,
  `attach_admin_update_queued`).

Read [reference/attached-configs.md](reference/attached-configs.md)
before writing or changing an attached config or a parent: it has the
full merge order, what the commit checks, per-virtual-host HTTPS and its
`421` behaviour, blocked resources, the owner's review, and a worked
example.

## Dependency graph

- **References:** Workspace, Certs (via `evtura.v1.Secret.Cert` resource
  entries), Envoy nodes (via `publishTarget.nodes`), other Envoy configs
  (resources they define, and an attached config's `parent`).
- **Referenced by:** other Envoy configs (including the configs attached
  to it).

## REST API

Base path `/api/v1/envoy` (spec: `openapi/envoy_config.yaml`, plus
`openapi/common.yaml` for shared schemas/params).

| Method | Path | Purpose |
|---|---|---|
| GET | `/configs` | List |
| POST | `/configs` | Create |
| GET | `/configs/{uuid}` | Get |
| PUT | `/configs/{uuid}` | Update |
| PATCH | `/configs/{uuid}` | RFC 7396 merge-patch — replaces `resources[]` wholesale if mentioned at all, no way to patch a single entry within it |
| DELETE | `/configs/{uuid}` | Delete |
| GET | `/configs/{uuid}/queue` | List queue entries |
| GET | `/configs/{uuid}/queue/{queueUuid}` | Get queue entry status |
| GET | `/configs/{uuid}/admin` | Get admin settings |
| PUT | `/configs/{uuid}/admin` | Update admin settings |
| PATCH | `/configs/{uuid}/admin` | Merge-patch admin settings |

Every request body may hold only the fields its schema lists; any other field is
refused with 400. That includes `workspace` in a PUT or PATCH (a resource's
workspace never changes) and read-only fields copied from a GET response, such
as `uuid`, `versionId` or `disabled` (admin settings change through `/admin`).
Build an update body from the fields you mean to set, not from a GET response.

### Worked example: a TLS listener backed by a Cert, routing to a Cluster

Wires three resource entries together in one config: an
`evtura.v1.Secret.Cert` entry supplies TLS material from an existing
Cert, a Listener terminates TLS using that material and routes HTTP
traffic, and a Cluster is where it routes to. The connection between the
Secret entry and the Listener is the SDS secret **name** — whatever
string you put in the Secret entry's `data.name` is exactly the name the
Listener's `tls_certificate_sds_secret_configs[].name` must match.

```
POST /api/v1/envoy/configs
Authorization: Bearer <api-key>

{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "web-tls-config",
  "publishTarget": { "targetType": "nodes", "nodes": ["018f4d2e-c9a1-7abc-9e3f-1a2b3c4d5e6f"] },
  "resources": [
    {
      "type": "evtura.v1.Secret.Cert",
      "data": { "uuid": "018f4d2e-c4e5-7f66-ad7b-906e1d5f4b38", "name": "web-tls-secret", "usage": "tlsCertificate" }
    },
    {
      "type": "envoy.config.cluster.v3.Cluster",
      "data": {
        "name": "web-backend-cluster",
        "connect_timeout": "1s",
        "load_assignment": {
          "cluster_name": "web-backend-cluster",
          "endpoints": [{ "lb_endpoints": [{ "endpoint": { "address": { "socket_address": { "address": "10.0.0.5", "port_value": 8080 } } } }] }]
        }
      }
    },
    {
      "type": "envoy.config.listener.v3.Listener",
      "data": {
        "name": "web-listener",
        "address": { "socket_address": { "address": "0.0.0.0", "port_value": 443 } },
        "filter_chains": [
          {
            "filter_chain_match": { "server_names": ["example.com"] },
            "transport_socket": {
              "name": "envoy.transport_sockets.tls",
              "typed_config": {
                "@type": "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext",
                "common_tls_context": {
                  "tls_certificate_sds_secret_configs": [{ "name": "web-tls-secret", "sds_config": { "ads": {}, "resource_api_version": "V3" } }]
                }
              }
            },
            "filters": [
              {
                "name": "envoy.filters.network.http_connection_manager",
                "typed_config": {
                  "@type": "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
                  "stat_prefix": "web",
                  "codec_type": "AUTO",
                  "route_config": {
                    "name": "web-routes",
                    "virtual_hosts": [{ "name": "web-vhost", "domains": ["example.com"], "routes": [{ "match": { "prefix": "/" }, "route": { "cluster": "web-backend-cluster" } }] }]
                  },
                  "http_filters": [{ "name": "envoy.filters.http.router", "typed_config": { "@type": "type.googleapis.com/envoy.extensions.filters.http.router.v3.Router" } }]
                }
              }
            ]
          }
        ]
      }
    }
  ]
}
```

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-d5f6-7077-be8c-a17f2e605c49",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET /configs/{uuid}/queue/{queueUuid}` until `status: "done"`,
then `GET` the config. This exact `listener`/`cluster` JSON was
round-tripped through Evtura's real Envoy protobuf conversion code
during authoring — it's valid, not just plausible-looking.

Some refusals come back at once, before anything is queued: a `create`,
`update` or `patch` whose `publishTarget.nodes` names a node that doesn't
exist or isn't shared with the config's workspace gets `400`, and a
`create` in a locked workspace gets `423`. The same checks run again when
the change is applied, along with everything under "When things are
checked" above.

A change to several nodes is committed only once it has passed snapshot
validation on every one of them, so one node's rejection holds it back
everywhere. Each node's snapshot queue takes one change at a time, and a
run waiting for an answer holds every later change to that node, other
teams' included. Discarding a stuck change from one node's queue
discards the whole config change on every node it targets.

Deleting a config takes it out of its nodes' next snapshots. It is kept,
returned with `deletedAt`, and may still run on a node, until a snapshot
without it passes validation there; `publishStatus` says what holds the
delete. Deleting an already deleted config needs `?forceDelete=true` (a
query parameter).

A disabled config holds none of its nodes, certs or other configs, so they
can be disabled, narrowed or deleted under it; a node deleted meanwhile is
removed from its `publishTarget.nodes`. Enabling it (an admin PATCH
with `"disabled": false`; a PUT also resets what it leaves out) checks each remaining reference again and is
refused with `400`, naming the reference, if one no longer passes.

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the
`evtura-mcp-server` skill), the `envoy_config` tool does
the same thing as the REST endpoint above — operations `create`, `get`,
`list`, `update`, `patch`, `delete`, `get_admin`, `update_admin`,
`patch_admin`, `list_queue`, `get_queue`, with the same
`body` shape as the REST request above. Call `tools/list` to confirm it's
actually available before assuming so; REST is the only path guaranteed
to work everywhere.

## Admin settings

`locked`, `disabled`, `sharing`. `locked` and `disabled` are optional and
default to false: an admin PUT that leaves one out sets it to false, and
an admin PATCH that leaves it out keeps its value. `sharing` defaults to
`selfWorkspaceOnly`; narrowing it is refused while a config it would
leave out uses this config's resources.

## Status fields

`clusterSyncStatus` and `publishStatus` (per-node, with a per-resource
`resourceStatus` breakdown down to `active`/`error`/`unused`/`blocked`).
`blocked` is on a parent: a resource attached configs are merged into
that Envoy rejected after an attached config's change; Envoy keeps
serving the copy it last accepted, and only that attached config's
changes reach the resource on that node until Envoy accepts a later copy.
An attached config's `publishStatus` has one entry per node of its
parent, or says why it is left out on a node. Queue `status`
(on `GET .../queue[/...]`) is the 8-value variant, including `waiting`:
the change is held by a validation workflow, waits for the cluster to
confirm it, or waits for its snapshot to be validated. It resumes by
itself, and `statusMessage` says what it waits for.

## Validation workflows

A queued envoy config create, update, delete or admin update runs every
matching validation workflow (resource type `envoy/config`) before it
commits. A create, update or enabling admin change of an attached config
also runs the parent's workspace's workflows for the `attach_`
operations, after the attaching workspace's own; those runs see the
parent, its other attachments and the merged result, and may not patch
(see [reference/attached-configs.md](reference/attached-configs.md)).
When a stage reads or inlines the queued config:

- Secret values (private keys, passwords, session ticket keys - every field
  Envoy marks sensitive) appear as `[redacted]`. Certificate chains and
  trusted CAs are shown when they hold only certificates, and read
  `[redacted]` whole otherwise. Evtura cert references
  (`evtura.v1.Secret.Cert`) are shown as they are.
- `PatchQueuedResource` may change any field. It may replace `resources`
  (arrays are replaced whole) only with resources that hold no
  `[redacted]` value; otherwise it returns `invalid_patch` and saves
  nothing. To keep the secrets, leave `resources` out of the patch.
- The config gate checks the config on its own terms. Evtura itself
  refuses name and listener-address clashes with other configs on a node
  (409, see "Names, listener addresses and virtual hosts"). Wider checks
  across configs on a node - overlapping wildcard addresses, missing
  clusters or secrets, one workspace's route hiding another's - belong in
  snapshot validation (the `evtura-envoy-snapshot` skill), not here.

## Docs

Give the user the matching link when it helps, and fetch the page
(WebFetch, or a web-fetch agent) when you need detail this skill doesn't
have:

- https://evtura.ai/docs/reference/envoy-configs: [resource types and what is checked when](https://evtura.ai/docs/reference/envoy-configs#resource-types), [using a Cert](https://evtura.ai/docs/reference/envoy-configs#using-a-cert), [attached configs](https://evtura.ai/docs/reference/envoy-configs#attached-configs), [deleting a config](https://evtura.ai/docs/reference/envoy-configs#deleting-a-config), [status](https://evtura.ai/docs/reference/envoy-configs#status)
- https://evtura.ai/docs/features/envoy#direct-and-attached-configs: direct and attached configs, with diagrams
- https://evtura.ai/docs/limitations/envoy-limits: [configs](https://evtura.ai/docs/limitations/envoy-limits#configs), [attached configs](https://evtura.ai/docs/limitations/envoy-limits#attached-configs), [snapshots](https://evtura.ai/docs/limitations/envoy-limits#snapshots)
- https://evtura.ai/docs/limitations/multi-tenancy-limits: [sharing an Envoy proxy](https://evtura.ai/docs/limitations/multi-tenancy-limits#sharing-an-envoy-proxy), [attached routes can take traffic](https://evtura.ai/docs/limitations/multi-tenancy-limits#attached-routes-can-take-traffic-from-others), [ways around the reference checks](https://evtura.ai/docs/limitations/multi-tenancy-limits#ways-around-the-reference-checks)
