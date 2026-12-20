# ClusterLoadAssignment

## Contents
- Before you write one — ask the user
- Required fields
- Minimal valid example
- Common variations
- Common validation errors
- Related resources

`envoy.config.endpoint.v3.ClusterLoadAssignment` lists the actual upstream
hosts for a cluster. It's almost always embedded inline as a `Cluster`'s
`load_assignment` field (see [cluster.md](cluster.md)) — only write it as
a standalone `resources[]` entry when the cluster uses `type: EDS`, i.e.
endpoints are meant to be updated independently of the cluster definition.

## Before you write one — ask the user

| Question | Maps to field | Why it matters |
|---|---|---|
| Which cluster is this feeding? | `cluster_name` | Must exactly match that `Cluster`'s `name` (or `eds_cluster_config.service_name` if set) — unchecked at write time, so get it right. |
| What are the actual host addresses/ports? | `endpoints[].lb_endpoints[].endpoint.address` | Not enforced by validation, but the assignment does nothing without it. |
| Multiple zones/localities, or one flat pool? | `endpoints[]` (one entry per locality) | Only relevant for zone-aware load balancing; a flat pool is one `endpoints[]` entry with all hosts. |

## Required fields

| Field | Required by | Notes |
|---|---|---|
| `cluster_name` | PGV, min 1 rune (also Evtura™-required, redundantly) | Must match the `Cluster.name` (or `eds_cluster_config.service_name`) this feeds — not cross-checked at write time. |
| `endpoints[].lb_endpoints[].endpoint.address` | Not required anywhere | Practically required — an endpoint with no address routes nothing. |
| `endpoints[].lb_endpoints[].endpoint` vs `.endpoint_name` (`HostIdentifier` oneof) | Not PGV-required | An `LbEndpoint{}` with neither set is schema-valid and useless. |
| `lb_endpoints[].load_balancing_weight` | Optional, but PGV-required `>= 1` if set | Omit it rather than setting `0`. |

## Minimal valid example

```json
{
  "cluster_name": "backend",
  "endpoints": [
    {
      "lb_endpoints": [
        { "endpoint": { "address": { "socket_address": { "address": "10.0.0.5", "port_value": 8080 } } } }
      ]
    }
  ]
}
```

## Common variations

- **Multi-locality**: give each `endpoints[]` entry a `locality` (region/
  zone/sub-zone) for zone-aware load balancing across multiple `endpoints[]`
  groups instead of one flat pool.
- **Not `endpoint_name` or LEDS.** Evtura doesn't serve endpoints as their
  own discovery resource (LEDS), so an `endpoint_name` reference or a
  cluster's `leds_cluster_locality_config` never resolves. Always give
  `endpoint.address` inline.
- **`named_endpoints`** map — lets a route pick a specific named endpoint
  via a request header; niche, only mention if the user asks for
  header-based endpoint selection.

## Common validation errors

- Empty `cluster_name` → PGV error (min-length) and, redundantly, Evtura™'s
  own "cluster load assignment cluster name is empty".
- `load_balancing_weight: 0` set explicitly → PGV error, "value must be
  greater than or equal to 1". Omit the field instead.
- `priority` on a `LocalityLbEndpoints` entry `> 128` → PGV error, "value
  must be less than or equal to 128".
- `cluster_name` not matching the actual `Cluster.name` it's meant to feed
  → **not checked at write time at all** — silently routes no traffic.

## Related resources

- `.proto` reference: trimmed local copy at
  [../proto/endpoint.proto](../proto/endpoint.proto) (no network needed);
  untrimmed web version at
  [endpoint.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/endpoint/v3/endpoint.proto)
  (`ClusterLoadAssignment`),
  [endpoint_components.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/config/endpoint/v3/endpoint_components.proto)
  (`LbEndpoint`/`LocalityLbEndpoints`) — version-pinned, see
  [common-patterns.md](common-patterns.md#where-these-schemas-come-from-protobuf-reference).
- [cluster.md](cluster.md) — the more common inline `load_assignment`
  form, and when `type: EDS` calls for this as a standalone resource
  instead.
- [common-patterns.md](common-patterns.md) — the `address`/`socket_address`
  shape.
