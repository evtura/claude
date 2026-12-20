# Common xDS patterns

## Contents
- Where these schemas come from (protobuf reference)
- The `typed_config`/`Any` pattern
- The `address`/`socket_address` shape
- The `config_source` pattern (ADS vs explicit)

Plumbing shared by multiple resource types. Read this before any of the
per-resource-type reference files if you haven't authored xDS JSON before.

## Where these schemas come from (protobuf reference)

Every xDS resource type is a [protobuf](https://protobuf.dev/) message,
defined in a `.proto` file in the
[envoyproxy/envoy](https://github.com/envoyproxy/envoy) repo (under
`api/envoy/...`). What you write in `resources[].data` is JSON in the
[protojson](https://protobuf.dev/programming-guides/json/) mapping of that
message — field names in `snake_case`, oneofs represented by which key is
present, enums as their string name, `google.protobuf.Any` as
`{"@type": ..., ...fields}`. This skill's field tables were built by
reading the pinned version's generated Go validation code directly (see
each file's citations), which is the same information the `.proto` file's
`[(validate.rules)]` annotations encode, just already compiled.

To browse the human-readable `.proto` source itself — full field comments,
enum docs, cross-references — Envoy publishes it as HTML, generated
straight from the `.proto` comments, at a URL pinned to a specific
release:

```
https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/<path>
```

Evtura™ pins `github.com/envoyproxy/go-control-plane v0.14.0` and its
generated API module `github.com/envoyproxy/go-control-plane/envoy v1.40.0`,
which corresponds to **Envoy v1.40.0** — the version baked into the URL
above. **This match matters**: Envoy's xDS schema changes across
releases, and a reference that isn't pinned to this exact version can give
a wrong answer that looks authoritative. (This was confirmed directly
while building this skill: a locally available `envoyproxy/envoy` checkout
on its `main` branch turned out to be v1.29 — several minor versions
behind the pin at the time — and was excluded from grounding for exactly
this reason.) If Evtura™'s `go-control-plane`/Envoy pin ever moves, swap
`v1.40.0` in the URL for the new version before trusting any field claim
from it.

[proto/](../proto/) vendors a local, trimmed copy of these same `.proto`
files (fields this skill discusses only — see `SKILL.md`'s "Raw protobuf
reference" section) for when you don't want a network round trip. It's a
copy taken from the URL pattern above at the pinned version, not an
independent source — the two agree by construction, not coincidence.

| Resource type | `.proto` reference (v1.40.0) |
|---|---|
| Listener | [listener.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/listener/v3/listener.proto), [listener_components.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/listener/v3/listener_components.proto) (`FilterChain`/`Filter`) |
| Cluster | [cluster.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/cluster/v3/cluster.proto) |
| RouteConfiguration | [route.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/route/v3/route.proto) |
| VirtualHost, Route | [route_components.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/route/v3/route_components.proto) |
| ScopedRouteConfiguration | [scoped_route.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/route/v3/scoped_route.proto) |
| ClusterLoadAssignment | [endpoint.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/endpoint/v3/endpoint.proto), [endpoint_components.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/endpoint/v3/endpoint_components.proto) (`LbEndpoint`/`LocalityLbEndpoints`) |
| Secret | [secret.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/extensions/transport_sockets/tls/v3/secret.proto) |
| Runtime | [rtds.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/service/runtime/v3/rtds.proto) |

(`evtura.v1.Secret.Cert` isn't in this table — it's not a real Envoy
proto, see [secret.md](secret.md).)

## The `typed_config`/`Any` pattern

Envoy filters, transport sockets, and several other extension points use
protobuf `Any`:

```json
{
  "name": "<filter-name-string>",
  "typed_config": {
    "@type": "type.googleapis.com/<fully.qualified.ProtoType>",
    "...": "fields of that proto type, inline"
  }
}
```

**`name` and `@type` are two independent strings — do not confuse them.**

- `@type` must be the exact fully-qualified protobuf message name, prefixed
  `type.googleapis.com/`. Get this wrong (typo, wrong package) and Evtura™'s
  `protojson` unmarshal of the `Any` fails outright — a clear error, easy to
  spot.
- `name` is a free string in the proto schema (`Filter.name` is only
  PGV-validated as "at least 1 rune long", nothing more) — but Evtura™'s own
  reference extraction pattern-matches specific well-known `name` values to find cross-resource
  references (e.g. `envoy.filters.network.http_connection_manager` to find
  the route it points at, `envoy.transport_sockets.tls` to find the secret
  it points at). Use a non-standard `name` and validation still passes, but
  Evtura™ silently stops tracking that dependency. Always use the canonical
  Envoy name string, not an arbitrary label.

## The `address`/`socket_address` shape

Used by `Listener.address` and by an endpoint's socket address:

```json
{
  "address": {
    "socket_address": { "address": "0.0.0.0", "port_value": 8080 }
  }
}
```

Not required by protobuf validation (protoc-gen-validate, "PGV" below) at
either the `Listener` or `Endpoint` level — both only validate the embedded
message *if present*. For a `Listener`, Evtura™'s own
`parseListenerAddrPorts` hard-errors if `address.socket_address.address` is
empty or `port_value` is `0`, so in practice it's required there even
though the Envoy schema itself doesn't force it. See
[listener.md](listener.md).

## The `config_source` pattern (ADS vs explicit)

Anywhere Envoy needs to fetch something dynamically — RDS route configs,
EDS endpoints, SDS secrets — it takes a `ConfigSource`:

```json
{ "ads": {}, "resource_api_version": "V3" }
```

vs. an explicit source (`api_config_source`, `path`, `self`). The
`config_source_specifier` oneof is PGV-required (you must pick one), but
any option satisfies validation.

**In Evtura™, always use `{"ads": {}, "resource_api_version": "V3"}`.**
Evtura™'s nodes fetch everything through its own embedded ADS (aggregated
discovery service) — there is no separate control plane to point at, so an
`api_config_source`/`path`/`self` config source doesn't apply here even
though it's schema-legal. This shape is reused identically by
`SdsSecretConfig.sds_config`, `Rds.config_source`, and
`EdsClusterConfig.eds_config` — see [secret.md](secret.md),
[route.md](route.md), and [cluster.md](cluster.md).
