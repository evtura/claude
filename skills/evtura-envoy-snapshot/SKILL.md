---
name: evtura-envoy-snapshot
description: Read and check Evtura Envoy snapshots - the complete xDS configuration a node is served, built from every Envoy config that publishes to it. Use when validating a queued snapshot in a validation workflow (resource type envoy/snapshot, operation create_queued), or when asked what a node's snapshot contains, why a config change has not reached a node, or how to find listener, port, TLS or reference conflicts across configs.
---

# Evtura envoy snapshot

This skill covers Envoy snapshot versions and how a validation workflow
checks them. For nodes themselves (fields, admin settings, REST) see
`evtura-envoy-node`; for the configs a snapshot is built from see
`evtura-envoy-config`; for workflow definitions, stages and tools see
`evtura-validation-workflow`. REST auth and conventions are in
`evtura-overview`.

## What a snapshot version is

Every Envoy node has a history of snapshot versions. A version is the
node's **whole** xDS configuration: every resource of every Envoy config
that publishes to the node, from any workspace. Evtura commits a new
version each time one of those configs changes (created, updated,
deleted, or its publish targets change) and the change passes
validation. So each version is cumulative: it holds the change that built
it plus everything already on the node.

A config change reaches its nodes through a per-node snapshot queue, and
is validated before anything is committed:

- The change queues one item per node it publishes to or removes from.
  Each node builds its oldest item on its newest committed snapshot, then
  every matching validation workflow (resource type `envoy/snapshot`,
  operation `create_queued`) checks it. With no matching workflow the
  item passes at once.
- Only when the change's items on **all** its nodes passed are they
  committed, together, as new snapshot versions. If any is rejected (or
  errors, or is discarded), none is: the config change fails with
  "committed but not published", and its nodes keep what they had.
- So every snapshot version that exists passed validation, and a
  rejected change never leaks into a later version: the next change on
  the node is built on the last committed one, without it.
- A node in `latest` mode is served its newest version. A node can pin any
  of its versions (`snapshot: {"mode": "specified", "version": N}`).
- An item whose run waits for an answer to a question holds its node,
  and the items queued behind it, other teams' changes included, until it
  is answered or the item is discarded
  (`DELETE /api/v1/envoy/nodes/{uuid}/snapshots/queue/{ticket}`, which
  discards the whole change on every node it targets). See
  `evtura-envoy-node` for the queue.
- A node never moves back to an older version on its own, even when the
  proxy rejects the new one: pin a known-good version to roll back.
- A deleted config stays on a node until a snapshot without it passes
  there, so rejecting a removal keeps the config running.

When you reject, name the config and resource at fault so its owner can
fix it.

## The snapshot you are validating

In a validation run the first user message is JSON with:

- `queuedResource`: `{"type": "envoy/snapshot", "uuid": <node uuid>,
  "operation": "create_queued"}`.
- `queuedResourceRequestBody`, when the stage inlines the body: the
  snapshot under validation (below), possibly trimmed by the stage's
  JSONata filter. `null` means the filter matched nothing. A stage's
  inline filter runs on the snapshot object itself, so its paths start at
  `configs`.

`GetQueuedResource` returns the same snapshot as `{"op":
"create_queued", "requestBody": <snapshot>}`; its `jsonataExpr` runs on
that object, so the contents are `requestBody.configs`. A snapshot cannot
be modified: a definition that lists `PatchQueuedResource` for
`envoy/snapshot` is refused when it is saved. To change what a node gets,
reject, and have the config's owner change the config.

The snapshot's fields (`NodeSnapshot` in `openapi/envoy_node.yaml`):

| Field | Meaning |
|---|---|
| `versionId` | For the snapshot under validation, its queue ticket (it gets a version id when committed). For a committed version, the version: higher is newer; ids are not sequential. |
| `createdByConfig` | `{uuid, versionId, op}` - the config change that built this snapshot. Usually the thing to scrutinise first. |
| `configStatus` | Every config (and config version) in this snapshot. |
| `configs` | The contents: one entry per config, ordered by `uuid` - `uuid`, `versionId`, `workspace`, `kind` and `config`. |
| `configs[].kind` | `direct`, or `attached` for a config merged into its `parent` on this node (below). |
| `configs[].parent`, `.attachment` | An attached config's parent, and its state here: `{status: "accepted" \| "conflicting", reason, warnings}`. |
| `configs[].merged`, `.warnings` | On a direct config with attached configs here: what Envoy receives after merging, and warnings about its own routes. |
| `configs[].config` | The config version as its author sent it: `name`, `description` and `resources`. For an update made with PATCH, the resulting config. |
| `configs[].config.resources[]` | `{type, data}`, plus `certInfo` on a cert reference. `type` is the resource type; `data` the resource as sent. |
| `deprecated` | A newer version has been committed for this node since. |

Common `type` values:

- `envoy.config.listener.v3.Listener`
- `envoy.config.cluster.v3.Cluster`
- `envoy.config.route.v3.RouteConfiguration`
- `envoy.config.endpoint.v3.ClusterLoadAssignment`
- `envoy.extensions.transport_sockets.tls.v3.Secret`
- `envoy.config.route.v3.VirtualHost` - a top-level virtual host,
  named `<route configuration>/<name>`
- `evtura.v1.Secret.Cert` - a reference to an evtura cert (below)
- `evtura.v1.RouteSet`, `evtura.v1.VirtualHostTls` - only in attached
  configs (below)

`data` is protojson with **camelCase field names** (`statPrefix`,
`filterChains`, `socketAddress`, `portValue`), whichever spelling the
author used: a config sent with `stat_prefix` shows `statPrefix`. Write
JSONata paths with the camelCase names. A resource's name is in
`data.name` (`data.clusterName` for a `ClusterLoadAssignment`). Values
are as sent: stat prefixes are not rewritten, whatever the node's
`preserveConfigStatPrefixes`.

### Cert references and `certInfo`

An `evtura.v1.Secret.Cert` resource's `data` is `{uuid, name, usage}`:
the evtura cert, the name of the TLS secret the node is sent for it
(what an SDS config names), and `usage` - `tlsCertificate` or
`validationContext`. The secret itself is not shown. Next to `data`,
`certInfo` has the public facts of the certificates the node was sent
for it:

```json
{"type": "evtura.v1.Secret.Cert",
 "data": {"uuid": "...", "name": "edge-tls", "usage": "tlsCertificate"},
 "certInfo": {"certificates": [
   {"subject": "CN=edge.example.com", "issuer": "CN=Example CA",
    "serialNumber": "1a2b3c", "notBefore": "2026-01-01T00:00:00Z",
    "notAfter": "2027-01-01T00:00:00Z",
    "dnsNames": ["edge.example.com", "www.edge.example.com"],
    "ipAddresses": [], "uris": [], "emailAddresses": [], "isCA": false}]}}
```

- `certificates` is the certificate chain for `tlsCertificate` (the leaf
  first, in the order the chain was stored) and the CA certificates for
  `validationContext`.
- `serialNumber` is hexadecimal; `notBefore` and `notAfter` are RFC 3339
  timestamps.
- A certificate that cannot be parsed is `{"error": "unparseable
  certificate"}`.
- No `certInfo` means the node was sent no TLS secret for the reference.
- Key material is never shown.

Use `certInfo` to check server names against the certificate's
`dnsNames`, and expiry against `notAfter`. A TLS secret or inline TLS
context written directly in a resource has no `certInfo`: its
certificate chain and trusted CA are shown as sent (PEM), certificates
only. One that holds anything else - a key pasted beside the certificate,
or stray text - reads `"[redacted]"` whole.

Secret material is redacted everywhere: private keys, passwords, session
ticket keys and other fields Envoy marks sensitive read `"[redacted]"`,
including inside inline TLS contexts. You cannot check a private key,
only that one is configured.

A resource shown with `data: {}` is not an empty resource: its data
could not be shown, so evtura withheld all of it. You cannot check it;
say so rather than guess.

`configs` includes configs from **other workspaces** that publish to
this node, shown the same way. Their `workspace` says whose they are.
Treat every config as part of the node. A config deleted since the
version was built has only `uuid` and `versionId`: say that you could
not check it rather than guess.

## Attached configs

An attached config (see `evtura-envoy-config` and its
`reference/attached-configs.md`) has no publish target: it reaches the
node through its parent and is merged into it. In `configs`:

- **The attached config's entry** has `kind: "attached"`, `parent`, and
  `attachment`:
  - `accepted`: merged into its parent here. Its `config` holds its route
    sets (`evtura.v1.RouteSet`: `data` `{name, parentVirtualHost,
    routes}`), virtual hosts, `evtura.v1.VirtualHostTls` and its own
    clusters and secrets, as its author wrote them.
  - `conflicting`: left out on this node as a whole, with the `reason` (a
    name another config already uses here, or a resource it references
    that isn't here). It has no `config` or `versionId`.
  - `warnings`: its routes that an earlier route of another config with
    the same match hides completely. Each warning is `{resource, warning}`,
    `resource` being the virtual host.
- **The parent's entry** keeps `config` as its owner wrote it, and gains:
  - `warnings`: its own routes running in a different order than written,
    because route sets are attached.
  - `merged`: every resource attaching changed, whole and as Envoy
    receives it, with the same field names as `config` resources and names
    as written. `merged.routeConfigurations`, by name: the parent's route
    configurations with attached routes and virtual hosts, routes in the
    order Envoy matches them, the `421` virtual hosts, and the route
    configurations generated for attached virtual hosts with their own
    HTTPS; with `vhds`, the virtual hosts served on demand are under
    `onDemandVirtualHosts`. `merged.listeners`: the parent's listeners
    that carry filter chains generated for attached virtual hosts with
    their own HTTPS. Every virtual host, route and filter chain carries
    `owner`, the uuid of the config it came from; a generated chain also
    carries `template`, the name of the parent's chain it copies.

Resources nothing was merged into appear only in each config's `config`,
where they are identical to what Envoy runs. So read `merged` for
whatever attaching touched (the route order, who owns each route, which
chain serves a domain) and `config.resources` for everything else.

Some checks only make sense on `merged`: one workspace's route hiding
another's, the order a virtual host's routes run in, and which
certificate serves which domain once attached virtual hosts have their
own TLS. The queries below that walk `config.resources` still work for
listeners, clusters and secrets; skip `conflicting` entries (they have no
`config`) and leave route sets and `VirtualHostTls` entries out of
name-clash checks (their names are scoped to their config).

## Reading snapshots, configs and nodes

Read the snapshot under validation with `GetQueuedResource` (above).
For everything else, use `GetResources` (listed on your stage as an
Evtura tool, with the types it may read):

| Arguments | Returns |
|---|---|
| `{"type": "envoy/snapshot", "uuids": ["<node uuid>"], "versionIdType": "specified", "versionId": <N>}` | Committed version N of the node's snapshot, contents included. |
| `{"type": "envoy/snapshot", "uuids": ["<node uuid>"]}` | The node's newest committed version - the one the snapshot under validation was built on (`latest` and `latestCommitted` are the same for snapshots). |
| `{"type": "envoy/node", "uuids": ["<node uuid>"]}` | The node. `servedSnapshotVersion` is the version it is served now; read that version to compare against it. |
| `{"type": "envoy/config", "uuids": ["<config uuid>"]}` | A config's current version (in your workspace's scope) as its owner wrote it. |
| `{"type": "cert", "uuids": ["<cert uuid>"]}` | An evtura cert (in your workspace's scope), its `key` `"[redacted]"`; a CA-only cert has no `cert` or `key`. Its `cert` and `caCertChain` show certificates only; one holding anything else reads `"[redacted]"`. For certs of other workspaces' configs, use `certInfo`. |

Rules that matter here:

- `GetResources` reads committed versions only; the snapshot under
  validation is not one yet. Compare the two to see what the change
  adds or removes.
- `versionIdType` defaults to `latestCommitted`. `specified` needs
  exactly one uuid.
- `envoy/snapshot` supports `GetResources` only. It cannot be listed,
  and it has no admin settings.
- A uuid you cannot read, or a version that is not the node's, comes back
  as `{"uuid": ..., "error": "not found"}` rather than failing the call.
- The result is a JSON array (one entry per uuid). `jsonataExpr` runs on
  that array, so a snapshot's contents are `$[0].configs`.
- JSONata returns a single match as a bare value, not a one-element
  array. An expression that matches nothing makes the call fail with
  "no results found", and a query whose `$filter` or `$map` keeps
  nothing returns `null`: for a conflict query, either means there is
  no conflict.

Snapshots are large. Always pass a `jsonataExpr` that keeps only what
the check needs.

Evtura checks every `jsonataExpr` before running it. Functions are
fine, but a function can only be assigned to a variable, called, or
passed as the function argument of `$map`, `$filter`,
`$reduce`, `$single`, `$sort`, `$each` or `$sift`: not put in an array or
object, returned, or passed to a function of your own. A function that
calls itself, directly or through other functions, is refused, and so is
`$eval`; use `**` or `$each` to reach nested data. A regular expression
can only be written directly as the pattern argument of `$contains`,
`$split`, `$match` or `$replace`, not stored in a variable. `~>` must be
followed by a function call (`x ~> $uppercase()`, not `x ~> $uppercase`),
and a built-in function's name (`$string`, `$count`, `$keys`, ...) can't
be assigned or used as a parameter. The queries below follow these rules.

## JSONata for the usual checks

These run as `GetQueuedResource`'s `jsonataExpr`, on the snapshot under
validation. For a committed version read with `GetResources`, use
`$[0].configs` in place of `requestBody.configs`; for an inline filter,
`configs`.

Every listener socket (address and port), with its config and workspace:

```
requestBody.configs.(
  $config := uuid;
  $workspace := workspace;
  config.resources[type = "envoy.config.listener.v3.Listener"].(
    $listener := data.name;
    [data.address.socketAddress, data.additionalAddresses.address.socketAddress].{
      "config": $config, "workspace": $workspace, "listener": $listener,
      "address": address, "port": portValue
    }
  )
)
```

Ports used by more than one listener:

```
(
  $sockets := requestBody.configs.(
    $config := uuid;
    config.resources[type = "envoy.config.listener.v3.Listener"].(
      $listener := data.name;
      [data.address.socketAddress, data.additionalAddresses.address.socketAddress].{
        "port": portValue, "address": address, "owner": $config & "/" & $listener
      }
    )
  );
  $ports := $distinct($sockets.port);
  $filter($ports, function($p) { $count($distinct($sockets[port = $p].owner)) > 1 }).(
    $p := $;
    {"port": $p, "listeners": $sockets[port = $p].(owner & " " & address)}
  )
)
```

Resources defined more than once (same type and name; a cert reference
counts as the TLS secret it becomes; route sets and `VirtualHostTls` are
scoped to their config, so they are left out):

```
(
  $secret := "envoy.extensions.transport_sockets.tls.v3.Secret";
  $all := requestBody.configs.(
    $config := uuid;
    config.resources[$not(type in ["evtura.v1.RouteSet", "evtura.v1.VirtualHostTls"])].{
      "key": (type = "evtura.v1.Secret.Cert" ? $secret : type) & " "
        & (type = "envoy.config.endpoint.v3.ClusterLoadAssignment" ? data.clusterName : data.name),
      "config": $config
    }
  );
  $filter($distinct($all.key), function($k) { $count($all[key = $k]) > 1 }).(
    $k := $;
    {"resource": $k, "configs": $all[key = $k].config}
  )
)
```

Clusters that routes send traffic to but no config defines:

```
(
  $res := requestBody.configs.config.resources;
  $defined := $res[type = "envoy.config.cluster.v3.Cluster"].data.name;
  $used := $distinct($res.data.**.route.cluster);
  $filter($used, function($c) { $not($c in $defined) })
)
```

SDS secrets that TLS contexts name but no config defines (a cert
reference defines the secret it names):

```
(
  $res := requestBody.configs.config.resources;
  $defined := $append(
    $res[type = "envoy.extensions.transport_sockets.tls.v3.Secret"].data.name,
    $res[type = "evtura.v1.Secret.Cert"].data.name);
  $used := $distinct($append($res.data.**.tlsCertificateSdsSecretConfigs.name,
    $res.data.**.validationContextSdsSecretConfig.name));
  $filter($used, function($s) { $not($s in $defined) })
)
```

TLS server names and certificates per filter chain:

```
requestBody.configs.(
  $config := uuid;
  config.resources[type = "envoy.config.listener.v3.Listener"].data.filterChains.{
    "config": $config,
    "serverNames": filterChainMatch.serverNames,
    "sdsSecrets": transportSocket.typedConfig.commonTlsContext.tlsCertificateSdsSecretConfigs.name,
    "inlineCertificates": transportSocket.typedConfig.commonTlsContext.tlsCertificates.certificateChain.inlineString
  }
)
```

The certificates behind every cert reference:

```
requestBody.configs.(
  $config := uuid;
  $workspace := workspace;
  config.resources[type = "evtura.v1.Secret.Cert"].{
    "config": $config, "workspace": $workspace, "cert": data.uuid,
    "secret": data.name, "usage": data.usage,
    "certificates": certInfo.certificates.{
      "subject": subject, "issuer": issuer, "dnsNames": dnsNames,
      "notAfter": notAfter, "isCA": isCA, "error": error
    }
  }
)
```

Every route of a merged virtual host, in the order Envoy matches it,
with the config that owns it:

```
requestBody.configs[$exists(merged)].(
  $parent := uuid;
  $each(merged.routeConfigurations, function($rc, $rcName) {
    [$rc.virtualHosts, $rc.onDemandVirtualHosts].{
      "parent": $parent, "routeConfiguration": $rcName, "virtualHost": name,
      "routes": routes.{"owner": owner, "match": match}
    }
  })
)
```

Merge warnings and attached configs left out on this node:

```
requestBody.configs[kind = "attached" and (attachment.status = "conflicting" or $exists(attachment.warnings))].{
  "config": uuid, "workspace": workspace, "parent": parent,
  "status": attachment.status, "reason": attachment.reason,
  "warnings": attachment.warnings
}
```

Which config's certificate serves which server names, including the
chains generated for attached virtual hosts with their own HTTPS:

```
requestBody.configs[$exists(merged.listeners)].(
  $each(merged.listeners, function($l, $name) {
    $l.filterChains.{
      "listener": $name, "chain": name, "owner": owner, "template": template,
      "serverNames": filterChainMatch.serverNames,
      "sdsSecrets": transportSocket.typedConfig.commonTlsContext.tlsCertificateSdsSecretConfigs.name
    }
  })
)
```

Certificates that have expired or expire within 30 days:

```
(
  $limit := $millis() + 30 * 24 * 60 * 60 * 1000;
  requestBody.configs.(
    $config := uuid;
    config.resources[type = "evtura.v1.Secret.Cert"].(
      $secret := data.name;
      certInfo.certificates[$toMillis(notAfter) < $limit].{
        "config": $config, "secret": $secret, "subject": subject, "notAfter": notAfter
      }
    )
  )
)
```

Server names a filter chain serves that its certificate does not cover
(`*.example.com` covers one label: `a.example.com`, not
`a.b.example.com` or `example.com`):

```
(
  $refs := requestBody.configs.config.resources[type = "evtura.v1.Secret.Cert"];
  $covers := function($n, $dns) { $n in $dns or ("*" & "." & $substringAfter($n, ".")) in $dns };
  requestBody.configs.(
    $config := uuid;
    config.resources[type = "envoy.config.listener.v3.Listener"].(
      $listener := data.name;
      data.filterChains.(
        $names := filterChainMatch.serverNames;
        $map(transportSocket.typedConfig.commonTlsContext.tlsCertificateSdsSecretConfigs.name, function($s) {
          (
            $dns := $refs[data.name = $s].certInfo.certificates[0].dnsNames;
            $missing := $filter($names, function($n) { $not($covers($n, $dns)) });
            $exists($missing)
              ? {"config": $config, "listener": $listener, "secret": $s, "notCovered": $missing, "dnsNames": $dns}
          )
        })
      )
    )
  )
)
```

An entry without `dnsNames` names a secret with no `certInfo`: one
written directly as a TLS secret resource, or one with no certificate.
Evtura's JSONata cannot parse the string `"*."` inside a function body,
which is why the query builds it as `"*" & "."`.

## Common checks

Apply whichever your stage's instructions ask for. These are the usual
ones:

- **Address and port conflicts.** Two listeners must not bind the same
  address and port. A wildcard address (`0.0.0.0`, `::`) overlaps every
  specific address of the same IP family on that port. So `0.0.0.0:443`
  in one config conflicts with `10.0.0.5:443` in another. Check
  `additionalAddresses` too. Conflicts across workspaces count: they are
  on the same node.
- **Duplicate resource names.** Two configs defining the same type and
  name fight over one xDS resource.
- **Dangling references.** Evtura already refuses, when a config change
  is applied, the references it tracks: route clusters (weighted and
  mirrored included), RDS and scoped route configuration names, the
  clusters of `ext_authz`, `jwt_authn` and gRPC access logs, aggregate
  cluster members, and SDS secret names. It also refuses removing a name
  another config still uses. So look for the ones it doesn't read: a TCP
  proxy's or rate limit filter's cluster, clusters chosen at request time
  (`cluster_header`, cluster specifier plugins), and EDS clusters with no
  load assignment.
- **TLS.**
  - The same server name should not be served by two filter chains on
    one listener.
  - A TLS context should have a certificate (inline or SDS).
  - A certificate should cover the server names its filter chain
    serves, and should not be expired or about to expire (`certInfo`).
  - A `validationContext` reference should hold CA certificates
    (`isCA: true`).
  - An inline certificate chain or trusted CA that reads `"[redacted]"`
    held something besides certificates (a pasted key, say): report it.
  - Minimum protocol versions should meet what the instructions require.
- **Removals.** Removing a name another config refers to through a
  tracked reference is already refused (above); a removal can still break
  the untracked references. Compare with the node's newest committed
  version (`GetResources`) to see what the change removes. Rejecting a
  config's deletion keeps the config, deleted but still on its nodes,
  until it is deleted again (with `forceDelete`) once the configs that
  depend on it are fixed. Reject a delete only when serving it would
  really break the node, and say which dependent configs must change.
- **Attached configs.** Check `merged`, not each config alone:
  - a route of one workspace that hides another's (`attachment.warnings`),
    or that takes paths the instructions reserve for another team.
    Evtura only warns about routes that can never match; a more specific
    path, a broad regex or a wildcard domain that takes traffic from
    another team's routes is not refused, so this check is the workflow's
    job;
  - attached configs left out on this node (`attachment.status:
    "conflicting"`) - not an error of the change under validation unless
    it caused them;
  - each attached virtual host with its own HTTPS is served by its own
    certificate (`merged.listeners`, owner and server names).
  Name an attached route by its config (`owner`), its route set and its
  match.
- **Scope of the change.** Start from `createdByConfig`. It is usually
  the cause, but a conflict can involve any config on the node, including
  ones owned by other workspaces.

When you reject, state the conflict precisely: which configs (uuid and
workspace), which resources, and which address, port, name or reference.
Your stage's instructions say how to report the verdict.

## REST

Outside a workflow, the same data is at:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/envoy/nodes/{uuid}/snapshots` | List a node's committed versions |
| GET | `/api/v1/envoy/nodes/{uuid}/snapshots/{versionId}?includeConfigs=true` | One version; `includeConfigs=true` adds `configs`, each config as its author sent it with `certInfo` on its cert references (omitted by default) |
| GET | `/api/v1/envoy/nodes/{uuid}/snapshots/queue` | The node's snapshot changes in progress and recently finished, with their status and message |
| DELETE | `/api/v1/envoy/nodes/{uuid}/snapshots/queue/{ticket}` | Discard a stuck change on all its nodes (node admin) |

The spec is `openapi/envoy_node.yaml`, with `openapi/common.yaml` for
shared schemas. A config's `publishStatus.details[]` entry for a node
shows `snapshotValidationStatus` - the status of the queue item carrying
that config version to the node, until it is committed - and a message,
for example "snapshot validation failed: <reason>".

## Docs

Give the user the matching link when it helps, and fetch the page
(WebFetch, or a web-fetch agent) when you need detail this skill doesn't
have:

- https://evtura.ai/docs/reference/envoy-nodes#snapshots: snapshot versions and the snapshot queue; [looking at a snapshot](https://evtura.ai/docs/reference/envoy-nodes#looking-at-a-snapshot)
- https://evtura.ai/docs/features/envoy#envoy-snapshots: what a snapshot is
- https://evtura.ai/docs/limitations/envoy-limits#snapshots: one change at a time, all or nothing, no automatic rollback
- https://evtura.ai/docs/limitations/multi-tenancy-limits#a-change-waiting-for-a-person-holds-the-node: waiting runs on shared nodes
- https://evtura.ai/docs/reference/validation-workflows#which-changes-it-checks: which workflows check snapshots
