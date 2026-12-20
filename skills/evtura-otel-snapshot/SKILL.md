---
name: evtura-otel-snapshot
description: Read and check Evtura otel snapshots - the complete configuration of the Evtura OpenTelemetry module every cluster member runs, built from every workspace's otel configs. Use when validating a newly built otel snapshot in a validation workflow (resource type otel/snapshot, operation create_queued), or when asked what an otel snapshot contains, why the OpenTelemetry module is not on the newest snapshot, or how to find receiver port clashes, broken pipelines, unapproved exporter destinations or cross-workspace processors.
---

# Evtura otel snapshot

This skill covers otel snapshots and how a validation workflow checks
them. For the otel configs a snapshot is built from (fields, component
types, REST) see `evtura-otel-config`; for workflow definitions, stages
and tools see `evtura-validation-workflow`. REST auth and conventions are
in `evtura-overview`.

## What an otel snapshot is

Every cluster member runs the Evtura OpenTelemetry module, and every
member runs the same configuration: the otel snapshot. There is one
snapshot history for the whole cluster, not one per workspace or node.

- A snapshot holds **every** enabled otel config from **every**
  workspace: receivers, processors, exporters, connectors, extensions
  and service pipelines.
- Evtura commits a new snapshot each time an otel config is created,
  updated, deleted, disabled or enabled and the change passes
  validation. Each snapshot is cumulative: it holds the change that
  built it plus everything already there.
- A deleted or disabled config is left out of the snapshot its change
  builds.

A config change reaches the OpenTelemetry module through the cluster-wide otel
snapshot queue, and is validated before anything is committed:

- Every change queues one item. Items are handled one at a time, the
  oldest first: the item is built on the newest committed snapshot, then
  each matching validation workflow (resource type `otel/snapshot`,
  operation `create_queued`) checks it. Only **global** workflows run:
  an otel snapshot belongs to no workspace, so a workspace workflow
  cannot target `otel/snapshot`. A global workflow limited to
  `selectedWorkspaces` does not run either. With no matching workflow
  the item passes at once, with the message "no validation workflow
  matched".
- Only an item that passed is committed, as a new snapshot version. A
  rejected (or errored, aborted or discarded) item is dropped: the
  config change stays committed but is not applied, its queue entry
  fails with "committed but not published", and members keep what they
  run.
- So every snapshot that exists passed validation, and a rejected change
  never leaks into a later snapshot: the next change, from any
  workspace, is built on the last committed snapshot, without it.
- In `latest` mode (the default) members run the newest snapshot. The
  otel settings can pin any snapshot (`snapshot: {"mode": "specified",
  "version": N}` on `PUT /api/v1/otel/settings`).
- An item whose run waits for an answer to a question holds every item
  queued behind it, from every workspace, until it is answered or the
  item is discarded (`DELETE /api/v1/otel/snapshots/queue/{ticket}`).

### Reject only for real problems

While a run checks one change, every later otel change in the cluster
waits for it. A rejection drops only the change under validation; the
config stays as its owner sent it until they change it again.

So when you reject a snapshot:

- Name the config at fault: its `uuid`, its `workspace` and its
  `name`. Its owner has to fix it; they read your message on the
  config's queue entry and publish status.
- Do not blame `createdByConfig` by default. It is the change that built
  this snapshot, but the problem may be an older config it now collides
  with.

## The snapshot you are validating

In a validation run the first user message is JSON with:

- `queuedResource`: `{"type": "otel/snapshot", "uuid": "otel-snapshot",
  "operation": "create_queued"}`.
- `queuedResourceRequestBody`, when the stage inlines the body: the
  snapshot under validation (below), possibly trimmed by the stage's
  JSONata filter. `null` means the filter matched nothing. A stage's
  inline filter runs on the snapshot object itself, so its paths start at
  `configs`, not `$[0].configs`.

`GetQueuedResource` returns the same snapshot as `{"op":
"create_queued", "requestBody": <snapshot>}`; its `jsonataExpr` runs on
that object, so the contents are `requestBody.configs`. A snapshot cannot
be modified: a definition that lists `PatchQueuedResource` (or enables
`inlinePatchBody`) for `otel/snapshot` is refused when it is saved. To
change what the OpenTelemetry module gets, reject, and have the config's owner
change the config.

The snapshot members apply now is not in the message: read it with
`GetOtelSettings` (below).

The snapshot's fields (`Snapshot` in `openapi/otel_config.yaml`):

| Field | Meaning |
|---|---|
| `versionId` | For a committed snapshot, its version: higher is newer. The snapshot under validation has none yet. |
| `createdByConfig` | `{uuid, versionID}` - the config change that built this snapshot. If its `uuid` is not in `configs`, the change removed that config (deleted or disabled it). |
| `configs` | One entry per config in the snapshot, ordered by `uuid`. |
| `configs[].uuid`, `configs[].versionID` | The config and the version of it in this snapshot. Note the capital `ID`. |
| `configs[].workspace` | The config's workspace. |
| `configs[].config` | The config version as its author sent it: `name`, `description` and `component`. It has `workspace` too only when the config was never updated since it was created (an update does not send one), so use `configs[].workspace`. For an update made with PATCH, the resulting config. |
| `configs[].config.component.componentType` | `receiver`, `processor`, `exporter`, `connector`, `extension` or `servicePipeline`. A pipeline may have been sent as `ServicePipeline`; the queries below compare it lowercased. |
| `configs[].config.component.identifier` | The implementation, e.g. `otlp`, `batch`, `filter`; for a service pipeline its signal: `metrics` (Evtura supports metrics pipelines only). |
| `configs[].config.component.data` | The component's configuration as its author wrote it (not on a service pipeline). |
| `configs[].config.component.receivers`, `.processors`, `.exporters` | A service pipeline's components, as the **uuids** of other configs in `configs`. |
| `deprecated` | A newer snapshot has been committed since. |

Pipelines name their components by config uuid, so every check works
from `configs`: look a uuid up in `configs` to find the component, its
type and its owner. The OpenTelemetry module configuration evtura assembles from
these configs is not shown.

The members' runtime status (`applyStatus`, `clusterSyncStatus`) is never
in what you are given - not in the body, not from `GetResources`, not
from `GetOtelSettings` - since its messages are free-text runtime errors
that are not redacted.

Secret material is redacted: exporter `headers` values, TLS `ca_pem`,
`cert_pem` and `key_pem`, and other fields the OpenTelemetry module marks secret
read `"[redacted]"`. You can check that a header or key is configured,
never its value. Cert references in `tls` blocks (`evtura_cert`,
`evtura_ca`, `evtura_client_ca`) are Cert UUIDs and are shown; the
material they stand for never is (read the Cert with `GetResources` type
`cert` for its certificates). File paths (`*_file`) are refused when a
config is saved, so they never appear.
Some values are `"[redacted]"` whole:

- `component.data`, for a component whose layout evtura does not know,
  or when the sent `componentType` or `identifier` does not match the
  config's.
- Any other `config` property than `name`, `description`, `workspace`
  and `component`, and any other `component` property than the ones
  listed above.
- The whole `component`, when one of its property names differs from a
  known one only in letter case.
- The whole `config`, when one of its own property names differs from a
  known one only in letter case, or when it cannot be read.

A config deleted since the snapshot was built has only `uuid` and
`versionID`. You cannot check what you cannot see: say so rather than
guess, and reject only if your instructions require the content.

`configs` includes configs from **every workspace**, even ones you could
not otherwise read. Treat every config as part of the one OpenTelemetry module.

## Reading snapshots and configs

Use `GetResources` (listed on your stage as an Evtura tool, with the
types it may read):

| Arguments | Returns |
|---|---|
| `{"type": "otel/snapshot", "uuids": ["otel-snapshot"], "versionIdType": "specified", "versionId": <N>}` | Snapshot N, contents included. |
| `{"type": "otel/snapshot", "uuids": ["otel-snapshot"], "versionIdType": "latest"}` | The newest committed snapshot - the one the snapshot under validation was built on. `latestCommitted` is the same. |
| `{"type": "otel/config", "uuids": ["<config uuid>"]}` | A config's current version as evtura stores it, not the body as written: typed fields, with `componentType` normalised to the component's type name (e.g. `"Exporter"`, `"ServicePipeline"`), plus its sharing; secrets redacted. |

Use `ListResources` with `{"type": "otel/config"}` to list configs (no
component data in the list).

Use `GetOtelSettings` (a separate Evtura tool; your stage must list it)
for the otel settings. It takes no arguments and returns:

```json
{"disabled": false, "snapshot": {"mode": "latest"}, "versionId": 9,
 "servedSnapshotVersion": 54}
```

- `disabled`: whether the OpenTelemetry module is stopped on every member.
- `snapshot`: the snapshot selection - `{"mode": "latest"}`, or
  `{"mode": "specified", "version": N}` for a pin.
- `versionId`: the settings' own version.
- `servedSnapshotVersion`: the snapshot the members apply now. Absent
  when there is none: the OpenTelemetry module is disabled, or no snapshot has been
  committed yet.

`GetOtelSettings` works only in a global run; the otel settings are
global.

Rules that matter here:

- The uuid of an otel snapshot is always `otel-snapshot`.
- Read the snapshot under validation with `GetQueuedResource` (or the
  inlined body). `GetResources` reads committed snapshots only; `latest`
  is the one the change was built on.
- To see what members run now, call `GetOtelSettings` and read the
  snapshot its `servedSnapshotVersion` names, the same way.
- `versionIdType` defaults to `latestCommitted`. `specified` needs
  exactly one uuid.
- `otel/snapshot` supports `GetResources` only, and only in a global
  run. It cannot be listed, and it has no admin settings.
- A version that does not exist comes back as `{"uuid": "otel-snapshot",
  "error": "not found"}` rather than failing the call.
- The result is a JSON array (one entry per uuid). `jsonataExpr` runs on
  that array, so the contents are `$[0].configs`.
- JSONata returns a single match as a bare value, not a one-element
  array. An expression that matches nothing makes the call fail with
  "no results found", and a query whose `$filter` or `$map` keeps
  nothing returns `null`: for a conflict query, either means there is
  no conflict.

Snapshots grow with every workspace's configs. Always pass a
`jsonataExpr` that keeps only what the check needs.

To work on each item of a list of plain values (endpoints, pipeline
component uuids), use `$map` or `$filter` with a named parameter, as the
queries below do, rather than `$` inside `.{...}`: Evtura's JSONata can
hand `$` over as a one-element array there. Use `$each(object,
function($value, $key) {...})` to walk an object.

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

The queries below read a `GetResources` result, so they start at
`$[0]`. For the snapshot under validation, start at `requestBody`
instead in a `GetQueuedResource` `jsonataExpr`, and drop the `$[0].`
in a stage's inline filter.

Every component, with its owner (a compact overview):

```
$[0].configs.{
  "uuid": uuid, "workspace": workspace, "name": config.name,
  "type": config.component.componentType,
  "identifier": config.component.identifier
}
```

Every receiver endpoint:

```
$[0].configs[config.component.componentType = "receiver"].{
  "config": uuid, "workspace": workspace, "name": config.name,
  "grpc": config.component.data.protocols.grpc.endpoint,
  "http": config.component.data.protocols.http.endpoint
}
```

Receiver ports used by more than one config:

```
(
  $eps := $[0].configs[config.component.componentType = "receiver"].(
    $c := $;
    $map(config.component.data.protocols.*.endpoint, function($e) {
      {"port": $split($e, ":")[-1], "endpoint": $e, "owner": $c.uuid & " (" & $c.workspace & ")"}
    })
  );
  $ports := $distinct($eps.port);
  $filter($ports, function($p) { $count($distinct($eps[port = $p].owner)) > 1 }).(
    $p := $;
    {"port": $p, "receivers": $eps[port = $p].(owner & " " & endpoint)}
  )
)
```

Pipelines, with the type and workspace of every component they use:

```
(
  $cfg := $[0].configs;
  $owned := function($u) {
    {"uuid": $u, "type": $cfg[uuid = $u].config.component.componentType,
     "workspace": $cfg[uuid = $u].workspace}
  };
  $cfg[$lowercase(config.component.componentType) = "servicepipeline"].{
    "pipeline": uuid,
    "signal": config.component.identifier,
    "owner": workspace,
    "receivers": $map(config.component.receivers, $owned),
    "processors": $map(config.component.processors, $owned),
    "exporters": $map(config.component.exporters, $owned)
  }
)
```

Pipeline references to configs the snapshot does not hold, or of the
wrong type (a receiver slot must name a receiver or connector, a
processor slot a processor, an exporter slot an exporter or connector):

```
(
  $cfg := $[0].configs;
  $bad := function($pipe, $slot, $uuids, $allowed) {
    $map(
      $filter($uuids, function($u) { $not($cfg[uuid = $u].config.component.componentType in $allowed) }),
      function($u) {
        {"pipeline": $pipe, "slot": $slot, "uuid": $u, "inSnapshot": $u in $cfg.uuid,
         "type": $cfg[uuid = $u].config.component.componentType}
      })
  };
  $cfg[$lowercase(config.component.componentType) = "servicepipeline"].(
    $c := config.component;
    [$bad(uuid, "receivers", $c.receivers, ["receiver", "connector"]),
     $bad(uuid, "processors", $c.processors, ["processor"]),
     $bad(uuid, "exporters", $c.exporters, ["exporter", "connector"])]
  )
)
```

`inSnapshot: false` means the pipeline names a config that is not in
this snapshot. That shouldn't happen: deleting or disabling a config a
pipeline uses is refused, so report it if you see it. `inSnapshot: true` with no `type`
is a config whose content is not shown (see above).

Pipelines that use the config that built this snapshot:

```
(
  $u := $[0].createdByConfig.uuid;
  $[0].configs[$u in config.component.receivers or $u in config.component.processors
    or $u in config.component.exporters].{
    "pipeline": uuid, "workspace": workspace, "signal": config.component.identifier
  }
)
```

Exporter destinations:

```
$[0].configs[config.component.componentType = "exporter"].{
  "config": uuid, "workspace": workspace, "name": config.name,
  "identifier": config.component.identifier,
  "endpoint": config.component.data.endpoint,
  "insecure": config.component.data.tls.insecure,
  "tlsCa": config.component.data.tls.evtura_ca,
  "tlsClientCert": config.component.data.tls.evtura_cert,
  "headers": $keys(config.component.data.headers)
}
```

Processors that can drop or change telemetry, with their settings:

```
$[0].configs[config.component.componentType = "processor"
  and config.component.identifier in ["filter", "attributes"]].{
  "config": uuid, "workspace": workspace, "name": config.name,
  "identifier": config.component.identifier, "data": config.component.data
}
```

## Common checks

Apply whichever your stage's instructions ask for. These are the usual
ones:

- **Receiver endpoint and port clashes.** Every member runs every
  receiver that a pipeline uses, on the same host, so two receivers
  must not listen on the same port - whichever workspaces own them. A
  wildcard host (`0.0.0.0`, `::`, or an empty host) overlaps every
  specific host on that port, so `0.0.0.0:4317` clashes with
  `localhost:4317`. A clash makes the OpenTelemetry module fail to start on every
  member. Only receivers referenced by a pipeline listen; an unused one
  is harmless until someone wires it, but flag it if the instructions
  ask. Evtura itself doesn't detect these clashes yet, including a
  receiver on an Envoy server's or Evtura's own port, so this check is
  the only guard.
- **Pipelines referencing missing components.** Every uuid in a
  pipeline's `receivers`, `processors` and `exporters` must be a config
  in `configs` of the right type. Also check that each pipeline has at
  least one receiver and one exporter, and that a pipeline's components
  suit its signal. Evtura supports metrics pipelines only.
- **Exporters to unapproved destinations.** Compare each exporter's
  `endpoint` with the destinations the instructions allow. Watch for
  `tls.insecure: true` (plaintext) to a remote host, and for a new
  exporter added to
  a pipeline another workspace owns, which copies that workspace's
  telemetry elsewhere.
- **Processors that drop or rewrite another workspace's telemetry.** A
  `filter` processor drops data and an `attributes` processor inserts,
  updates, deletes or hashes attributes. A processor only acts on the
  pipelines that list it. It matters when one of those pipelines
  receives telemetry through a receiver owned by another workspace, or
  when a workspace adds its processor to a pipeline it does not own. Use
  the pipelines query to see who owns what.
- **Removals.** Deleting or disabling a component that a pipeline (or,
  for an extension, a receiver or exporter) still uses is refused, so a
  removal never strands a pipeline. Only deleting or disabling a
  *pipeline* can leave something unconnected: a connector
  with no enabled pipeline on the other side. That isn't an error: the
  connector's use is left out of the running module, and its
  `publishStatus.inactiveReason` says why. An update can still change a
  component that pipelines use, so compare with the snapshot it was
  built on (`GetResources`, `latest`) to see what changed. Rejecting a
  delete holds it: the config stays, deleted, and members keep running
  it until a later removal of it passes.
- **Scope of the change.** Start from `createdByConfig`. It is usually
  the cause, but a clash can involve any config, including ones owned by
  other workspaces.

When you reject, state the problem precisely: which configs (uuid,
workspace and name), which component, and which port, endpoint,
reference or processor. Your stage's instructions say how to report the
verdict.

## REST

Outside a workflow, the same data is at:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/otel/snapshots` | List the committed snapshots |
| GET | `/api/v1/otel/snapshots/{version}?includeConfigs=true` | One snapshot; `includeConfigs=true` adds each config's workspace and the config as its author sent it (omitted by default) |
| GET | `/api/v1/otel/snapshots/queue` | The snapshot changes in progress and the ones finished in the last seven days, newest first: `ticket`, `configUuid`, `configVersionId`, `op` (`set` or `remove`), `status` and `statusMessage`, `queueUuid` |
| DELETE | `/api/v1/otel/snapshots/queue/{ticket}` | Discard a change in progress, to free the queue behind it. Aborts its validation run. Needs `otel-settings-manager` |
| GET | `/api/v1/otel/settings` | `snapshot` (the selection), `servedSnapshotVersion` (what members are served now) and each member's `runtimeStatus` |

The spec is `openapi/otel_config.yaml`, with `openapi/common.yaml` for
shared schemas. Until a config's snapshot is committed, its
`publishStatus.details[]` entry for a member shows
`snapshotValidationStatus` - the status of its queue item - and an
`errorMessage`: for example, "Otel is up; waiting for snapshot
validation" or "Otel is up; snapshot validation failed: <reason>". A
deleted config stays listed, with `deletedAt`, until a snapshot without
it is committed; its message then reads "Delete held: snapshot
validation failed: <reason>". `forceDelete` on the already-deleted
config queues a new removal.

## Docs

Give the user the matching link when it helps; fetch the page when you
need more detail than this skill has.

- https://evtura.ai/docs/reference/otel-configs#snapshots - the snapshot
  queue, statuses and discarding.
- https://evtura.ai/docs/reference/otel-configs#global-settings - pinning
  a snapshot and `runtimeStatus`.
- https://evtura.ai/docs/features/opentelemetry#opentelemetry-snapshots -
  how snapshots work, in short.
- https://evtura.ai/docs/reference/validation-workflows#which-changes-it-checks
  - which workflows run on `otel/snapshot`.
- https://evtura.ai/docs/limitations/multi-tenancy-limits#port-conflicts -
  receiver port clashes aren't detected yet.
