---
name: crafting-envoy-xds
description: Helps construct and validate the individual Envoy xDS resource payloads (Listener, Cluster, RouteConfiguration, ScopedRouteConfiguration, VirtualHost, ClusterLoadAssignment, Secret, Runtime, and Evtura™ AI platform's evtura.v1.Secret.Cert reference) that go in an Evtura™ Envoy config's resources[].data field. Use when writing, editing, or debugging the *contents* of an Envoy xDS resource — a listener, cluster, route, TLS secret, runtime layer — as opposed to the outer Evtura™ envelope (workspace/publishTarget/resources[].type), which is covered by the evtura-envoy-config skill.
---

# Crafting Envoy xDS resources

Evtura™'s Envoy config API lets you submit `resources[]`, each
`{type, data}`. `data` looks like an opaque JSON blob but isn't one:
Evtura™ unmarshals it into the real Envoy protobuf struct for the declared
`type` and validates it against that protobuf's actual schema. That check
runs when the change is applied, not when the request arrives: an invalid
`data` still gets a 202, and its queue entry ends `failed` with the
validation error, so always poll the queue entry. This skill helps you write a `data` payload that's both
schema-valid and functionally correct for each of the 9 `type` values it
covers (Evtura™ has 11; see "Fitting into Evtura™" below for the other
two). Envoy discovery types outside those 11 aren't served: no ECDS
(`config_discovery` on a filter) and no LEDS
(`leds_cluster_locality_config`), so write filter settings into
`typed_config` and list endpoints in a `ClusterLoadAssignment`.

Every field claim here is grounded in the exact `go-control-plane`
version Evtura™ pins (`v0.14.0`, envoy API `v1.40.0`),
not the latest upstream docs, which may describe a different version.
Every extension Envoy 1.40 defines is accepted (Lua and Wasm included);
Evtura keeps no allow-list. A proxy on an older Envoy may reject a field
it doesn't know, which shows in the config's `publishStatus`. If
that pin ever moves, re-verify before trusting these tables. For the
underlying `.proto` schema itself — browsable, version-pinned, one page
per resource type — see
[reference/common-patterns.md](reference/common-patterns.md#where-these-schemas-come-from-protobuf-reference).

## Quick start

Smallest possible `resources[].data` for `envoy.config.cluster.v3.Cluster`:

```json
{
  "name": "backend",
  "connect_timeout": "1s",
  "load_assignment": {
    "cluster_name": "backend",
    "endpoints": [{ "lb_endpoints": [{ "endpoint": { "address": { "socket_address": { "address": "10.0.0.5", "port_value": 8080 } } } }] }]
  }
}
```

## Elicitation workflow

Before drafting any resource's `data`, open that resource's reference file
below and walk through its **"Before you write one — ask the user"**
table with the user instead of guessing. This matters most for: protocol
choice (TCP passthrough vs HTTP routing), plaintext vs TLS, and static vs
dynamic (EDS) upstream discovery. A wrong guess either fails validation
outright, or — more dangerously — passes validation while being silently
non-functional (several fields across these resource types are required
in practice but not enforced by any validator; each reference file's
"Required fields" table calls these out explicitly).

## Resource types

- [reference/listener.md](reference/listener.md) — `envoy.config.listener.v3.Listener`.
  Binds an address/port; TCP vs HTTP, plaintext vs TLS.
- [reference/cluster.md](reference/cluster.md) — `envoy.config.cluster.v3.Cluster`.
  Upstream host group: discovery type, load balancing, health checks.
- [reference/route.md](reference/route.md) — `envoy.config.route.v3.RouteConfiguration`,
  `ScopedRouteConfiguration`, and `VirtualHost`. The HTTP routing table
  between a Listener and its Clusters.
- [reference/endpoint.md](reference/endpoint.md) — `envoy.config.endpoint.v3.ClusterLoadAssignment`.
  The actual upstream host addresses for a Cluster.
- [reference/secret.md](reference/secret.md) — real
  `envoy.extensions.transport_sockets.tls.v3.Secret` vs Evtura™'s
  `evtura.v1.Secret.Cert`. **Read this before writing any TLS config** —
  the two options have very different validation guarantees.
- [reference/runtime.md](reference/runtime.md) — `envoy.service.runtime.v3.Runtime`.
  Arbitrary key/value runtime overrides; deliberately short.

## Shared xDS mechanics

[reference/common-patterns.md](reference/common-patterns.md) — where the
`.proto` schemas come from (with a version-pinned link per resource
type), the `typed_config`/`Any` extension pattern, the
`address`/`socket_address` shape, and the `config_source` (always
`{"ads": {}}` in Evtura™) pattern. Read this first if you haven't authored
xDS JSON before; every other file here assumes it.

## Raw protobuf reference

[proto/](proto/) vendors a trimmed local copy of the `.proto` schema for
each resource type — no network access needed for anything this skill
discusses. Each file is cut down to just the fields/oneofs/enums covered
in the matching `reference/*.md` (the full messages are often huge — e.g.
`Cluster` is ~1,145 lines upstream), with a header comment naming the
exact upstream file(s), the pinned version (`v1.40.0`), and a link to the
untrimmed file for anything trimmed out. Prefer `proto/` when offline;
prefer the web links in `common-patterns.md` when you need a field this
skill doesn't cover. No file for `evtura.v1.Secret.Cert` — it isn't a real
Envoy proto (see `reference/secret.md`).

## Fitting into Evtura™

This skill only covers what goes inside one `resources[].data` entry. For
the outer envelope — `workspace`, `publishTarget`, the `resources[].type`
enum, REST/MCP request shapes, and a full worked example wiring a
`evtura.v1.Secret.Cert` + `Cluster` + `Listener` together — see the
`evtura-envoy-config` skill. That `type` enum has 11 values: the 9 this
skill covers plus `evtura.v1.RouteSet` and `evtura.v1.VirtualHostTls`,
which are Evtura-only, allowed only in attached configs, and documented
in the `evtura-envoy-config` skill (its `reference/attached-configs.md`)
rather than here.

## Docs

Give the user the matching link when it helps, and fetch the page
(WebFetch, or a web-fetch agent) when you need detail this skill doesn't
have:

- https://evtura.ai/docs/features/envoy#supported-resources: the resource types Evtura serves
- https://evtura.ai/docs/reference/envoy-configs#resource-types: what is checked when; [using a Cert](https://evtura.ai/docs/reference/envoy-configs#using-a-cert)
- https://evtura.ai/docs/limitations/envoy-limits: [Envoy versions and resources](https://evtura.ai/docs/limitations/envoy-limits#envoy-versions-and-resources), [references that aren't checked](https://evtura.ai/docs/limitations/envoy-limits#some-references-arent-checked), [clusters chosen at request time](https://evtura.ai/docs/limitations/envoy-limits#clusters-chosen-at-request-time-arent-checked), [stat names are Evtura's](https://evtura.ai/docs/limitations/envoy-limits#stat-names-are-evturas)
