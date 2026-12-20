# Cluster

## Contents
- Before you write one — ask the user
- Required fields
- Minimal valid example
- Common variations
- Common validation errors
- Related resources

`envoy.config.cluster.v3.Cluster` defines an upstream group of hosts
(discovery method, load-balancing policy, health checking, TLS) that
Listener routes can send traffic to by name.

## Before you write one — ask the user

| Question | Maps to field | Why it matters |
|---|---|---|
| Are upstream hosts fixed/known now, resolved by DNS, or discovered dynamically (EDS)? | `type` | Picks `STATIC`, `STRICT_DNS`/`LOGICAL_DNS`, or `EDS`. Wrong choice is schema-valid but functionally broken (e.g. `EDS` with no `eds_cluster_config` validates fine and serves no traffic). |
| How should traffic be balanced across hosts? | `lb_policy` | Defaults to round robin if you don't ask — fine for most cases, but confirm if the user needs session affinity (`RING_HASH`, `MAGLEV`) or least-request. |
| Should Envoy actively health-check upstream hosts? | `health_checks[]` | Optional, but if the user wants unhealthy hosts automatically removed from rotation, this needs a fully-specified entry (see Required fields — it's all-or-nothing). |
| Does this cluster need TLS to its upstreams? | `transport_socket` | Same SDS-secret-name pattern as a Listener's downstream TLS — see [secret.md](secret.md). |
| If `STATIC`/inline: what are the actual upstream addresses? | `load_assignment` | See [endpoint.md](endpoint.md) — this is a full `ClusterLoadAssignment` embedded inline. |

## Required fields

| Field | Required by | Notes |
|---|---|---|
| `name` | PGV, min 1 rune (also Evtura™-required, redundantly) | Referenced by a route's `route.cluster` and by `load_assignment.cluster_name`. |
| `type` | Not required — unset means `STATIC` (enum value `0`) | `type` is actually one branch of a `oneof cluster_discovery_type` (the other is `cluster_type`, for pluggable custom cluster types — not covered here); leaving the whole oneof unset is what "defaults to STATIC" means structurally. Relies on `load_assignment` being inline. If you meant `EDS`, you must set `type` explicitly. |
| `lb_policy` | Not "must be set" — unset means `ROUND_ROBIN` (enum value `0`) | Always schema-valid either way. |
| `connect_timeout` | Optional, but PGV-required `> 0s` if present | Don't set it to `"0s"` — omit it instead if you don't have an opinion. |

## Minimal valid example

Static cluster with one inline endpoint:

```json
{
  "name": "backend",
  "connect_timeout": "1s",
  "load_assignment": {
    "cluster_name": "backend",
    "endpoints": [
      { "lb_endpoints": [{ "endpoint": { "address": { "socket_address": { "address": "10.0.0.5", "port_value": 8080 } } } }] }
    ]
  }
}
```

## Common variations

- **Discovery type** (`type`, exact enum values): `STATIC` (0, default —
  hosts come from inline `load_assignment`), `STRICT_DNS` (1), `LOGICAL_DNS`
  (2) — both resolve `load_assignment` endpoint addresses as hostnames —
  `EDS` (3 — hosts come from a separate `ClusterLoadAssignment` resource,
  requires `eds_cluster_config.eds_config`, typically `{"ads": {}}` — see
  [common-patterns.md](common-patterns.md)), `ORIGINAL_DST` (4).
- **Load-balancing policy** (`lb_policy`): `ROUND_ROBIN` (0, default),
  `LEAST_REQUEST` (1), `RING_HASH` (2, consistent hashing), `RANDOM` (3),
  `MAGLEV` (5), `CLUSTER_PROVIDED` (6), `LOAD_BALANCING_POLICY_CONFIG` (7,
  defers to the newer `load_balancing_policy` field).
- **Active health checking**: add a `health_checks[]` entry with one of
  `http_health_check`/`tcp_health_check`/`grpc_health_check` set (this
  oneof is PGV-required inside a `HealthCheck` entry) plus `timeout`,
  `interval`, `unhealthy_threshold`, `healthy_threshold` — all four are
  independently PGV-required once you add any `health_checks[]` entry at
  all; there's no partial form. `health_checks[]` takes at most 8 entries
  (PGV). If you configure more than one, give each a `name` — Envoy's
  schema docs say it's required with multiple health checks on a cluster,
  but no validator enforces it.
- **Upstream TLS**: `transport_socket = {"name": "envoy.transport_sockets.tls", "typed_config": {"@type": "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.UpstreamTlsContext", ...}}`
  — same SDS-secret-name-reference pattern as a Listener's downstream TLS.

## Common validation errors

- `connect_timeout: "0s"` set explicitly → PGV error, "value must be
  greater than 0s". Omit the field instead if you have no opinion.
- A `health_checks[]` entry missing any of `timeout`/`interval`/
  `unhealthy_threshold`/`healthy_threshold`, or missing the
  `health_checker` oneof (none of `http_health_check`/`tcp_health_check`/
  `grpc_health_check`/`custom_health_check` set) → PGV error naming the
  missing field.
- More than 8 `health_checks[]` entries → PGV error, "value must contain
  no more than 8 item(s)".
- `type: EDS` with no `eds_cluster_config` set → **not caught by any
  validator** — schema-valid, functionally broken (no hosts ever
  discovered). Always ask which discovery type before writing this.
- `load_assignment.cluster_name` not matching this cluster's own `name` →
  **not checked at write time** — a classic silent misconfiguration. Keep
  them identical unless you specifically know why they'd differ.

## Related resources

- `.proto` reference: trimmed local copy at
  [../proto/cluster.proto](../proto/cluster.proto) (no network needed);
  untrimmed web version at
  [cluster.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/cluster/v3/cluster.proto)
  (version-pinned — see
  [common-patterns.md](common-patterns.md#where-these-schemas-come-from-protobuf-reference)).
- [endpoint.md](endpoint.md) — the shape of `load_assignment` (or the
  separate `ClusterLoadAssignment` resource when `type: EDS`).
- [secret.md](secret.md) — supplying `transport_socket` TLS material.
- [common-patterns.md](common-patterns.md) — `config_source`/ADS pattern
  used by `eds_cluster_config.eds_config`.
- the `evtura-envoy-config` skill — the outer `resources[]` envelope this
  payload goes inside.
