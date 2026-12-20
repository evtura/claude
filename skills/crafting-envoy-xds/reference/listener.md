# Listener

## Contents
- Before you write one — ask the user
- Required fields
- Minimal valid example
- Common variations
- Common validation errors
- Related resources

`envoy.config.listener.v3.Listener` binds an address/port on the Envoy
node and defines the filter chain(s) that process connections arriving on
it. It's the entry point of a data path — routing, TLS termination, and
protocol handling for a listener's traffic are all configured inside it or
in resources it references.

## Before you write one — ask the user

| Question | Maps to field | Why it matters |
|---|---|---|
| What address and port should this listen on? | `address.socket_address.{address,port_value}` | Not enforced by Envoy's schema, but Evtura™ rejects a Listener with this missing — see below. |
| TCP passthrough (raw proxy) or HTTP (routing, headers, retries)? | `filter_chains[].filters[].name`/`typed_config` | Picks between `tcp_proxy` and `http_connection_manager` — different required sub-fields, different capabilities. |
| Plaintext or TLS-terminating? | `filter_chains[].transport_socket` | Determines whether a `Secret`/`evtura.v1.Secret.Cert` entry is also needed elsewhere in `resources[]`. |
| If TLS: which existing Cert should supply the certificate? | `common_tls_context.tls_certificate_sds_secret_configs[].name` | Must exactly match the `name` of a `evtura.v1.Secret.Cert` (or `Secret`) entry elsewhere in the same config — see [secret.md](secret.md). |
| If HTTP: is the route config inline, named (RDS), or scoped? | `route_config`/`rds`/`scoped_routes` | See [route.md](route.md) for the tradeoffs. |
| Does this listener need to pick a filter chain by SNI (multiple certs/domains on one port)? | `filter_chains[].filter_chain_match.server_names` | Only needed for multi-tenant TLS on a single port; a single unconditional filter chain is simpler otherwise. |

## Required fields

| Field | Required by | Notes |
|---|---|---|
| `name` | Not required by protobuf validation ("PGV") | Not enforced, but give it one anyway — you need it to reference/replace this listener later via LDS. |
| `address.socket_address.address`, `.port_value` | Evtura™ (its own listener address check) | PGV doesn't require `address` at all; Evtura™ hard-errors if it's missing or `port_value` is `0`. |
| `filter_chains[].filters[].name` | PGV, min 1 rune | Must be the canonical Envoy filter name string — see [common-patterns.md](common-patterns.md). |
| `filter_chains[].filters[].typed_config` | Not PGV-required | A `Filter` with a `name` but no `typed_config` validates successfully and does nothing — a silent no-op, not an error. |

## Minimal valid example

Plaintext HTTP listener on `:8080`, routing everything to a cluster named
`backend` via an inline route config:

```json
{
  "name": "http-listener",
  "address": { "socket_address": { "address": "0.0.0.0", "port_value": 8080 } },
  "filter_chains": [
    {
      "filters": [
        {
          "name": "envoy.filters.network.http_connection_manager",
          "typed_config": {
            "@type": "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
            "stat_prefix": "http",
            "route_config": {
              "name": "local-routes",
              "virtual_hosts": [
                { "name": "all", "domains": ["*"], "routes": [{ "match": { "prefix": "/" }, "route": { "cluster": "backend" } }] }
              ]
            },
            "http_filters": [
              { "name": "envoy.filters.http.router", "typed_config": { "@type": "type.googleapis.com/envoy.extensions.filters.http.router.v3.Router" } }
            ]
          }
        }
      ]
    }
  ]
}
```

## Common variations

- **TCP passthrough** instead of HTTP: use filter
  `name: "envoy.filters.network.tcp_proxy"`,
  `typed_config["@type"]: "type.googleapis.com/envoy.extensions.filters.network.tcp_proxy.v3.TcpProxy"`.
  Requires `stat_prefix` (PGV, min 1 rune) and a cluster specifier
  (`cluster` or `weighted_clusters`, PGV-required oneof) — no HTTP routing
  concepts apply.
- **TLS termination**: add
  `filter_chains[].transport_socket = {"name": "envoy.transport_sockets.tls", "typed_config": {"@type": "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext", "common_tls_context": {"tls_certificate_sds_secret_configs": [{"name": "<secret-name>", "sds_config": {"ads": {}, "resource_api_version": "V3"}}]}}}`.
  No `transport_socket` on a filter chain means plaintext — that's Envoy's
  documented default, not an Evtura™ convention.
- **HTTP route config source**: `route_config` (inline, shown above) vs
  `rds` (named, references a separate `RouteConfiguration` resource by
  `route_config_name` — that name must be non-empty or Evtura™ rejects it
  with "route config name is empty") vs `scoped_routes` (per-request scope
  selection among multiple route configs). See [route.md](route.md).
  Give `rds` a `config_source` of `{"ads": {}, "resource_api_version": "V3"}`
  (see [common-patterns.md](common-patterns.md)). PGV no longer requires
  `rds.config_source` (v1.32.4 did; v1.40.0 doesn't), so don't count on
  schema validation to flag a missing one.
- **SNI-based filter chain selection**: give a filter chain
  `filter_chain_match: {"server_names": ["example.com"]}` to pick it only
  for that TLS SNI, and add more filter chains for other domains/certs on
  the same port. Omit `filter_chain_match` for a single unconditional
  chain.

## Common validation errors

- Wrong or misspelled `@type` URL in any `typed_config` → the `Any`
  unmarshal itself fails before `ValidateAll()` even runs — surfaces as an
  unmarshal error, not a field-level validation message.
- HTTP connection manager with none of `rds`/`route_config`/`scoped_routes`
  set → PGV error, `RouteSpecifier: value is required`.
- TCP proxy with neither `cluster` nor `weighted_clusters` set → PGV error,
  `ClusterSpecifier: value is required`.
- `rds.route_config_name` present but empty → Evtura™ error, "route config
  name is empty" (not a PGV error — PGV doesn't require this field at all).
- Listener with no `address` or `port_value: 0` → Evtura™ rejects it even
  though the Envoy schema alone would accept it.

## Related resources

- `.proto` reference: trimmed local copy at
  [../proto/listener.proto](../proto/listener.proto) (no network needed);
  untrimmed web version at
  [listener.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/listener/v3/listener.proto),
  [listener_components.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/listener/v3/listener_components.proto)
  (`FilterChain`/`Filter`) — version-pinned to match this repo's
  `go-control-plane` dependency; see
  [common-patterns.md](common-patterns.md#where-these-schemas-come-from-protobuf-reference).
- [common-patterns.md](common-patterns.md) — the `typed_config`/`Any` and
  `address` shapes used here.
- [route.md](route.md) — what goes in `route_config`/behind `rds`.
- [cluster.md](cluster.md) — what a route's `route.cluster` points at.
- [secret.md](secret.md) — supplying `tls_certificate_sds_secret_configs`.
- the `evtura-envoy-config` skill — how this fits into the outer
  `resources[]` envelope, with a full worked example combining a
  Listener, Cluster, and `evtura.v1.Secret.Cert`.
