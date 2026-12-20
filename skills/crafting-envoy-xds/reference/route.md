# RouteConfiguration, ScopedRouteConfiguration, VirtualHost

## Contents
- Before you write one — ask the user
- RouteConfiguration
- VirtualHost
- Anatomy of a route entry
- ScopedRouteConfiguration
- Minimal valid example
- Common validation errors
- Common variations
- Related resources

Four related pieces of the HTTP routing model, covered together since
they're almost always authored as a unit: a `RouteConfiguration` holds
`VirtualHost`s, each `VirtualHost` holds `Route` entries, and a
`ScopedRouteConfiguration` is an alternate way to select among multiple
`RouteConfiguration`s per-request. Ask the user which shape they need
before drafting (see [listener.md](listener.md)'s "route config source"
question) — most setups only need one `RouteConfiguration` with one
`VirtualHost`.

## Before you write one — ask the user

| Question | Maps to field | Why it matters |
|---|---|---|
| What request domain(s)/host header(s) should this virtual host match? | `virtual_hosts[].domains` | `["*"]` for catch-all, or specific hostnames if this listener serves multiple sites. |
| What path(s) should route, and to which cluster(s)? | `routes[].match` / `routes[].route.cluster` | The core of the routing table — get this list from the user rather than guessing. |
| Any need for traffic splitting (canary/percentage rollout) instead of one fixed cluster? | `routes[].route.weighted_clusters` | Changes the cluster-specifier shape — see Common variations. |
| Named (RDS), inline, or scoped route config? | see [listener.md](listener.md) | Determines whether this is a standalone resource entry or embedded in the Listener. |

## RouteConfiguration

`envoy.config.route.v3.RouteConfiguration` — a named set of virtual hosts,
referenced by a Listener's HTTP connection manager either inline
(`route_config`) or by name via RDS (`rds.route_config_name`).

| Field | Required by | Notes |
|---|---|---|
| `name` | Not PGV-required, but Evtura™-required ("route config name is empty") | Must match the `route_config_name` an `rds` block references it by. |
| `virtual_hosts[]` | Optional at both layers | A `RouteConfiguration` with zero virtual hosts is schema-valid and routes nothing. |

## VirtualHost

Selects by request domain/host header; holds the actual `routes[]`.

| Field | Required by | Notes |
|---|---|---|
| `name` | PGV, min 1 rune | Inline (inside a `RouteConfiguration`'s `virtual_hosts[]`): for identification/stats only — not matched against anything. Top-level (its own `envoy.config.route.v3.VirtualHost` entry in `resources[]`): Evtura™ requires `<route configuration name>/<name>` — see below. |
| `domains` | PGV, min 1 item, each matching `^[^\x00\n\r]*$` | Use `["*"]` for a catch-all virtual host. A domain may appear only once per route configuration (inline plus top-level, case-insensitive). |

**Top-level `VirtualHost` resources.** A `VirtualHost` written as its own
`resources[]` entry (not inline in a `RouteConfiguration`) belongs to a
`RouteConfiguration` in the same config — or, for an attached config, in
its parent — and its `name` must be `<route configuration name>/<name>`:

- **Route configuration without `vhds`:** Evtura™ appends the virtual host
  to that route configuration's `virtual_hosts`, after the inline ones,
  ordered by name. Any name after the prefix, several domains and
  wildcards all work.
- **Route configuration with `vhds`:** Envoy requests virtual hosts on
  demand as `<route configuration>/<host>`, so the name must be exactly
  `<route configuration>/<host>` and `domains` exactly `[<host>]` —
  lowercase, no wildcard, optional `:<port>`. Envoy asks with the port the
  client sent, so set `strip_any_host_port` on the HTTP connection manager
  to serve `host:port` requests from the `host` virtual host.

Inline virtual hosts keep the plain meaning above. For the full naming
and clash rules, see the `evtura-envoy-config` skill's "Names, listener
addresses and virtual hosts" section.

## Anatomy of a route entry

Each `VirtualHost.routes[]` entry is a `Route`, and this is where most
authoring mistakes happen — it has three separate required-oneof layers:

```json
{
  "match": { "prefix": "/" },
  "route": { "cluster": "backend" }
}
```

| Field | Required by | Notes |
|---|---|---|
| `match` | PGV, must be non-nil | The whole entry is invalid without a matcher. |
| `match.<path-specifier>` | PGV-required oneof | One of `prefix`, `path` (exact), `safe_regex`, `connect_matcher`, `path_separated_prefix`, `path_match_policy`. |
| the route's action | PGV-required oneof | One of `route`, `redirect`, `direct_response`, `filter_action`, `non_forwarding_action`. |
| `route.<cluster-specifier>` (if `route` chosen) | PGV-required oneof | One of `cluster`, `cluster_header`, `weighted_clusters`, `cluster_specifier_plugin`, `inline_cluster_specifier_plugin`. |

## ScopedRouteConfiguration

An alternate way to reach a `RouteConfiguration` — instead of one fixed
route config per listener, a "scope key" derived from the request selects
among several. Only needed for multi-tenant routing where different
requests on the same listener should see entirely different route tables;
skip this and use a plain `route_config`/`rds` unless the user specifically
needs that.

| Field | Required by | Notes |
|---|---|---|
| `name` | PGV, min 1 rune | |
| `key` | PGV, must be non-nil | |
| `key.fragments[]` | PGV, min 1 item | The pieces that make up the scope key. |
| `route_configuration` / `route_configuration_name` | Neither individually required | Pick inline route config or by-name reference, same tradeoff as a Listener's `route_config` vs `rds`. |

## Minimal valid example

A standalone `RouteConfiguration` (for use via `rds`, or copy the
`virtual_hosts` array straight into a Listener's inline `route_config`):

```json
{
  "name": "local-routes",
  "virtual_hosts": [
    {
      "name": "all",
      "domains": ["*"],
      "routes": [
        { "match": { "prefix": "/" }, "route": { "cluster": "backend" } }
      ]
    }
  ]
}
```

## Common validation errors

- `match` present with none of `prefix`/`path`/`safe_regex`/etc. set →
  PGV error, `PathSpecifier: value is required`.
- A route entry with `match` but no action (`route`/`redirect`/
  `direct_response`) set → PGV error, oneof "value is required".
- `route.route` set but none of `cluster`/`cluster_header`/
  `weighted_clusters` set → PGV error, `ClusterSpecifier: value is
  required`.
- `VirtualHost.domains: []` → PGV error, "value must contain at least 1
  item(s)".

## Common variations

- Route config source: inline `route_config` vs named `rds` (references
  this `RouteConfiguration` by `name`) vs `scoped_routes` — see
  [listener.md](listener.md).
- Cluster selection: single `route.cluster` vs `route.weighted_clusters`
  (percentage-based traffic split, e.g. canary) vs `route.cluster_header`
  (cluster name taken from a request header).
- Path matching: `prefix` (most common) vs `path` (exact match) vs
  `safe_regex`.

## Related resources

- `.proto` reference: trimmed local copy at
  [../proto/route.proto](../proto/route.proto) (no network needed);
  untrimmed web version at
  [route.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/route/v3/route.proto)
  (`RouteConfiguration`),
  [route_components.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/route/v3/route_components.proto)
  (`VirtualHost`/`Route`),
  [scoped_route.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/route/v3/scoped_route.proto)
  (`ScopedRouteConfiguration`) — version-pinned, see
  [common-patterns.md](common-patterns.md#where-these-schemas-come-from-protobuf-reference).
- [listener.md](listener.md) — where a `RouteConfiguration` gets attached
  (`route_config` inline or `rds` by name).
- [cluster.md](cluster.md) — what `route.cluster` names must match.
- the `evtura-envoy-config` skill — the outer `resources[]` envelope.
