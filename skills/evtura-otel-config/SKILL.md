---
name: evtura-otel-config
description: Create, read, update, delete OpenTelemetry pipeline components (receivers, processors, exporters, service pipelines) and manage the global settings of the Evtura OpenTelemetry module, via REST. Use when the user wants to build a metrics pipeline, wire receivers/exporters together, or asks about otel component status or the OpenTelemetry module's global settings.
---

# Evtura otel config

This skill covers the `otel_config` resource specifically. For what
Evtura is, the full resource dependency graph, RBAC roles, REST auth
conventions (base URL, `Authorization: Bearer <api-key>` header, how to
craft a request/response from the spec), and versioning/status
conventions, see the `evtura-overview` skill. For the async queue + `PATCH` pattern used
by the `/configs` endpoints below, see
`evtura-overview/reference/rest-api.md`'s "Async queue & PATCH" section
— note `/settings` and `/snapshots` are **not** queued, see below.

Covers two distinct things under one domain: a global, cluster-wide
**settings** singleton, and workspace-scoped pipeline **configs** for
the Evtura OpenTelemetry module.

**Evtura supports metrics pipelines only.** Don't build or suggest traces
or logs pipelines, even though the API accepts `traces` and `logs` as a
pipeline's `identifier`. The module adds what only Evtura knows (which
workspace and config each of Envoy's data points belongs to) and splits
the data between workspaces. For sampling, aggregation or enrichment from
other sources, export to a standalone OpenTelemetry Collector and do it
there.

## Settings (global, not workspace-scoped)

| Field | Type | Notes |
|---|---|---|
| `disabled` | boolean | Disable the OpenTelemetry module on every cluster member. |
| `snapshot` | object | Which snapshot members run: `{"mode": "latest"\|"specified", "version": <int>}` (schema `SnapshotSelection`). `latest` (the default) runs the newest snapshot; `specified` pins every member to `version`. Every snapshot passed validation before it was committed, so any existing version can be pinned (one that does not exist is a 400). |

Read-only: `clusterSyncStatus`, `runtimeStatus`, `servedSnapshotVersion` (the snapshot every member is served now), `versionId`.

## Configs (workspace-scoped)

Each config is one pipeline **component**.

| Field | Type | Required | Notes |
|---|---|---|---|
| `workspace` | string (UUID) | Yes | Immutable after creation. |
| `component` | object | Yes | `{"identifier": "...", "componentType": "...", "data": {...}}` (or, for `servicePipeline`, `receivers`/`processors`/`exporters` instead of `data` — see below). `componentType` and `identifier` cannot change on update: a PUT or PATCH that changes either is refused, so create a new config instead. |
| `name` / `description` | string | No | 1-128 and 1-256 characters. Names need not be unique. |

`component.componentType` is one of: `receiver` (`identifier: "otlp"`),
`processor` (`identifier`: one of `attributes`, `batch`, `filter`,
`memory_limiter`, `evtura_attributes_v1`), `exporter` (`identifier`: one
of `otlp`, `otlphttp`, `prometheusremotewrite`, `nop`), `connector`
(`identifier`: `forward` or `evtura_workspace_v1`), `extension`
(`identifier`: `basicauth` or `bearertokenauth`), `servicePipeline`
(`identifier`: `metrics`, the only signal Evtura supports).

Rules for some components:

- **`filter`** takes only OTTL conditions. Its older `include`/`exclude`
  settings are refused once a pipeline uses it. An OTTL condition is at
  most 4096 bytes, 64 per processor.
- **`attributes` and `filter`**: a regular expression is at most 1024
  bytes, 64 per processor; an `attributes` processor has at most 64
  actions.
- **Extensions** (`basicauth`, `bearertokenauth`) can be used only by
  components of their own workspace, whatever their sharing, because they
  hold a credential. A receiver names one in
  `protocols.<grpc|http>.auth.authenticator`, an exporter in
  `auth.authenticator`, by UUID.
- **An exporter with an authenticator** sends only over TLS: a gRPC
  `otlp` exporter can't set `tls.insecure`, and `otlphttp` and
  `prometheusremotewrite` endpoints must be `https://`.
- **Attribution covers Envoy's metrics only.** Other metrics, such as an
  application's, pass through as sent, with no workspace. Send those to a
  receiver and pipeline in the team's own workspace.
- **Receiver port clashes aren't detected.** Two receivers on one port,
  or a receiver on an Envoy server's or Evtura's own port, stop every
  workspace's metrics on that member. Agree port ranges per workspace, or
  check them in a global `otel/snapshot` workflow (see the
  `evtura-otel-snapshot` skill).

The identifier, missing or malformed fields and the component's shape are
checked when the request arrives (400). References to other configs and
Certs, and the resulting module configuration, are checked when the
change is applied, and fail its queue entry.

### `evtura_attributes_v1`

evtura's processor attributes each Envoy export to the node that sent it,
identified by the listener and cluster version gauges Envoy reports
(`listener_manager.lds.version`, `cluster_manager.cds.version`). evtura
serves each node version strings that only that node receives and changes
them with every configuration change and at least daily; an earlier value
stays valid until five minutes after the proxy has accepted a newer one for
both listeners and clusters.

- An export whose gauges carry no valid value of one node is passed on with
  every data point `unattributed`. evtura counts such exports on its own
  metric `evtura.otel.unidentified_exports` by `reason`: `no_gauge`,
  `unknown_hash` (a made-up value, or a node's UUID), `expired_hash`,
  `two_nodes` or `deleted_node`. Member logs note each reason at most once a
  minute per sender, never with the value.
- Every version gauge (listener, cluster and route configuration) is
  removed from its output: no exporter or connector after it receives them.
- In a pipeline that uses it, only `memory_limiter` may come before it, and
  the pipeline receives only from receivers.
- A receiver that feeds such a pipeline must use TLS on every protocol it
  enables, with a certificate and key (`evtura_cert` or
  `cert_pem`/`key_pem`). These rules are checked when the otel snapshot is
  built; a change that breaks one is rejected.
- A pipeline on the same receiver that doesn't use the processor receives
  Envoy's metrics as sent, version gauges included, and with them each
  proxy's current credential: give such a pipeline its own receiver.

### Connectors

A connector joins pipelines: one lists it in `exporters`, another in
`receivers`. A pipeline of another workspace that the connector is shared
with can only list it in `receivers`; only the connector's own workspace
exports into it. With `selectedWorkspaces` sharing, list the connector's
own workspace too, or its own pipelines can't use it; with `none`, no
pipeline can.

- `forward` passes everything its exporting pipelines send to every
  receiving pipeline.
- `evtura_workspace_v1` gives each workspace only its own metrics. A
  pipeline of the connector's workspace that uses `evtura_attributes_v1`
  exports into it (without the processor it is refused); each receiving
  pipeline gets the data points of its own workspace's configs
  (`evtura.scope` `workspace`), plus the node-level scopes (`node_health`,
  `node_inventory`, `bootstrap`, `unattributed`) the connector's admin
  settings grant its workspace, from proxies of the connector's own
  workspace only. What it receives carries `evtura.node_id`,
  `evtura.node_uuid` and `evtura.workspace` (the receiving workspace) on
  the resource and `evtura.uuids` and `evtura.scope` on each point; infra's
  cluster ID, proxy workspace and version IDs are removed, and so is
  `evtura.workspaces` (the attribution processor's list of owning
  workspaces), which `evtura.workspace` replaces. Its `data` must be `{}`.

### TLS with Certs

A component's `tls` block names Certs by UUID instead of carrying PEM or
file paths:

| Key | The Cert must have | Effect |
|---|---|---|
| `evtura_cert` | certificate and key | served (receiver) or presented as a client certificate (exporter) |
| `evtura_ca` | CA chain | verifies the other side (`ca_pem`) |
| `evtura_client_ca` | CA chain | requires client certificates issued by the chain (receivers only) |

Where they go: an `otlp` receiver's `protocols.grpc.tls` and
`protocols.http.tls` (all three keys); the `tls` of an `otlp` or
`otlphttp` exporter (`evtura_cert`, `evtura_ca`); a
`prometheusremotewrite` exporter's `http.tls`, or its top-level `tls`
when `http` is not set (with `http` set, a top-level reference is
rejected, since the exporter would not use it). The same Cert may appear
under several keys. An mTLS receiver:

```json
"protocols": { "grpc": { "endpoint": "0.0.0.0:4317",
  "tls": { "evtura_cert": "<server-cert-uuid>", "evtura_client_ca": "<client-ca-uuid>" } } }
```

and an exporter that verifies its backend with a private CA and presents
a client certificate: `"tls": {"evtura_ca": "<ca-uuid>", "evtura_cert":
"<client-cert-uuid>"}`.

Refused when the config is created or updated:

- file paths (`cert_file`, `key_file`, `ca_file`, `client_ca_file`) in any
  component, `client_ca_file_reload`, and any key containing `::` (nest
  the settings instead);
- a cert key outside the places above (any `evtura_*` key in a processor,
  connector or extension included);
- `evtura_cert` together with `cert_pem`/`key_pem`, or `evtura_ca` with
  `ca_pem` (inline `cert_pem`, `key_pem` and `ca_pem` on their own stay
  accepted);
- a Cert that doesn't exist, is disabled or deleted, isn't shared with
  the config's workspace, or lacks the part the key uses.

Refused when the otel snapshot is built: a `tls` block with a certificate
but no key, or a key but no certificate, and a receiver's `tls` block
with neither (`"tls": {}`), whether or not a pipeline uses the component.

Every otel snapshot carries the material of the Certs it uses, as of when
it was built, so a pinned snapshot always starts the same way. When a Cert
rotates, each otel config that uses it gets an internal update (its
trigger detail names the Cert) and the new snapshot carries the new
material; a pinned snapshot keeps the old material until a newer one is
pinned or the mode goes back to `latest`. Configs and snapshot views show
the Cert UUIDs, never the material. A Cert update that removes a part an
enabled otel config uses is refused (see the `evtura-cert` skill).

## Dependency graph

- **References:** Workspace, Certs (by UUID in `tls` blocks), other Otel configs (a
  `servicePipeline` component references other configs' UUIDs).
- **Referenced by:** other Otel configs.

## REST API

Base path `/api/v1/otel` (spec: `openapi/otel_config.yaml`, plus
`openapi/common.yaml` for shared schemas/params).

| Method | Path | Purpose |
|---|---|---|
| GET | `/settings` | Get global settings |
| PUT | `/settings` | Update global settings |
| GET | `/snapshots` | List the OpenTelemetry module's publish history (committed snapshots) |
| GET | `/snapshots/{version}` | Get one historical snapshot |
| GET | `/snapshots/queue` | Snapshot changes in progress and recently finished |
| DELETE | `/snapshots/queue/{ticket}` | Discard a snapshot change in progress |
| GET | `/configs?workspace={uuid}` | List one workspace's configs (`workspace` is required) |
| POST | `/configs` | Create |
| GET | `/configs/{uuid}` | Get |
| PUT | `/configs/{uuid}` | Update |
| PATCH | `/configs/{uuid}` | RFC 7396 merge-patch |
| DELETE | `/configs/{uuid}` | Delete; refused while another config references it. `?forceDelete=true` removes one already deleted |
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

`/settings` and `/snapshots` above are **not** queued — they respond
synchronously (`200`), unlike every `/configs` mutation.

A `/configs` change is done only once its otel snapshot is committed:
after the change itself commits, it queues one item in the cluster-wide
otel snapshot queue (`GET /snapshots/queue`), which is built on the
newest committed snapshot, validated by the `otel/snapshot` workflows and
committed. If that snapshot is rejected (or discarded), the queue entry
fails with "committed but not published": the config keeps the change,
but no member applies it. See the `evtura-otel-snapshot` skill.

### Worked example: a working metrics pipeline

A pipeline needs at least one `receiver` and one `exporter`, wired
together by a `servicePipeline` component that references both by
**UUID** — components on their own don't do anything until a
`servicePipeline` references them.

1. Create an `otlp` receiver:

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "otlp-receiver",
  "component": { "identifier": "otlp", "componentType": "receiver", "data": { "protocols": { "grpc": { "endpoint": "0.0.0.0:4317" } } } }
}
```
`→ { "code": 202, "message": "Create request has been queued for processing", "uuid": "<receiver-uuid>", "queueUuid": "<queue-uuid>" }`
(poll `GET /api/v1/otel/configs/<receiver-uuid>/queue/<queue-uuid>` until `done`, then `GET` the config — every step below follows the same pattern, omitted from here on for brevity)

This pipeline doesn't use `evtura_attributes_v1`, so TLS is optional. A
receiver that feeds a pipeline using `evtura_attributes_v1` must use TLS:
add `"tls": {"evtura_cert": "<cert-uuid>"}` inside `"grpc"`, naming a
Cert with a certificate and key, and `"evtura_client_ca":
"<ca-cert-uuid>"`, naming a Cert with a CA chain, to require client
certificates issued by that CA (see "TLS with Certs" above).

2. Create an `otlp` exporter (`identifier: "nop"` with `data: {}` accepts
   and discards everything, useful for trying a pipeline without a real
   backend):

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "otlp-exporter",
  "component": { "identifier": "otlp", "componentType": "exporter", "data": { "endpoint": "otel-collector.example.com:4317", "tls": { "insecure": true } } }
}
```
`→ { "code": 202, "message": "Create request has been queued for processing", "uuid": "<exporter-uuid>", "queueUuid": "<queue-uuid>" }`

(`"tls": {"insecure": true}` means a **plaintext** connection, without
TLS; the backend must accept plaintext gRPC. Omit `tls` to connect over
TLS verified against the system's root certificates, use `"tls":
{"evtura_ca": "<ca-uuid>"}` to verify against a private CA, or
`"insecure_skip_verify": true` to keep TLS without verifying the
backend. An exporter that uses an auth extension must use TLS.)

3. (Optional) A `batch` processor in between:

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "batch-processor",
  "component": { "identifier": "batch", "componentType": "processor", "data": { "timeout": "5s", "send_batch_size": 1000 } }
}
```
`→ { "code": 202, "message": "Create request has been queued for processing", "uuid": "<processor-uuid>", "queueUuid": "<queue-uuid>" }`

4. Wire them together — `identifier` picks the signal (`metrics`, the
   only one Evtura supports); `receivers`/`processors`/`exporters` are
   the config UUIDs from steps 1-3, not their names:

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "metrics-pipeline",
  "component": {
    "identifier": "metrics",
    "componentType": "servicePipeline",
    "receivers": ["<receiver-uuid>"],
    "processors": ["<processor-uuid>"],
    "exporters": ["<exporter-uuid>"]
  }
}
```
`→ { "code": 202, "message": "Create request has been queued for processing", "uuid": "<pipeline-uuid>", "queueUuid": "<queue-uuid>" }`

Once the queue entry for each step above reaches `done`, each referenced
component's `referencedByOtelConfigs` lists the pipeline's UUID, and the
OpenTelemetry module on every cluster member picks up the wiring — check each
component's `publishStatus` to confirm it went live.

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the
`evtura-mcp-server` skill), the `otel_config` tool does
the same thing as the REST endpoints above — operations `create_config`,
`get_config`, `list_configs`, `update_config`, `patch_config`,
`delete_config`, `get_config_admin`, `update_config_admin`,
`patch_config_admin`, `list_config_queue`, `get_config_queue`,
`get_settings`, `update_settings`, `list_snapshots`, `get_snapshot`,
`list_snapshot_queue`, `discard_snapshot_queue_item`.
Call `tools/list` to confirm it's actually available before assuming so;
REST is the only path guaranteed to work everywhere.

## Admin settings

Configs only — `locked`, `disabled`, `sharing`. The global settings
singleton has no separate admin sub-object. Disabling a config, or
narrowing its sharing, is refused while a config it would leave out
uses it. An `evtura_workspace_v1`
connector also has `nodeScopes` (workspace UUID → the node-level scopes it
gets; an empty list gives nothing) and `defaultNodeScopes` (for an admitted
workspace with no entry). Each workspace named must be admitted by the
sharing settings; a PUT that leaves them out clears them, a PATCH merges
(`{"nodeScopes": {"<uuid>": null}}` removes one entry). Example:
`{"sharing": {"type": "allWorkspaces"}, "nodeScopes": {"<ws_shop>":
["node_health"]}, "defaultNodeScopes": []}`.

## Status fields

Every config component has `clusterSyncStatus` and `publishStatus`
(otel's own shape — different from Envoy config's field of the same
name). The global settings singleton has `clusterSyncStatus` plus
`runtimeStatus` (is the OpenTelemetry module itself running on every
member). A config's queue `status` (on `GET .../queue[/...]`) is the
8-value variant, including `waiting`: the change is held by a validation
workflow, waits for the cluster to confirm it, or waits for its otel
snapshot (queued behind other changes, or being validated), and
`statusMessage` says what it waits for. Until the
config's snapshot is committed, each `publishStatus.details[]` entry
carries `snapshotValidationStatus` (the snapshot change's status:
`queued`, `validating`, `passed`, `failed`, `error`, `aborted` or
`discarded`) and an `errorMessage` saying why.

## Validation workflows

A queued otel config create, update, delete or admin update runs every
matching validation workflow (resource type `otel/config`) before it
commits. When a stage reads or inlines a queued or committed config:

- Secret values appear as `[redacted]`: every field any OpenTelemetry
  component treats as secret, such as `headers` and inline TLS `ca_pem` /
  `cert_pem` / `key_pem`, wherever it appears in `data` - whatever the
  component's `identifier`. Cert references (`evtura_cert`, `evtura_ca`,
  `evtura_client_ca`, each a Cert UUID) and every other field are shown
  as written. A
  component the OpenTelemetry module has no implementation for (the `basicauth` and
  `bearertokenauth` extensions), or a component whose `componentType` or
  `identifier` cannot be told apart, shows its whole `data` as
  `[redacted]`.
- Only values the OpenTelemetry module marks secret are hidden. A secret placed in an
  ordinary field (say, an attribute value in an attributes processor) is
  shown.
- `PatchQueuedResource` may change any field, but a patch that leaves a
  `[redacted]` value where a secret belongs returns `invalid_patch` and
  saves nothing. Patches merge objects key by key but replace arrays
  whole, so to keep the secrets, leave those keys (or the whole `data`) out
  of the patch; an array holding a secret cannot be edited through a
  workflow. The workspace of a create and the `componentType` of an update
  cannot be changed, and a key may not appear twice in different case.
- An approved delete removes the config once a snapshot without it is
  committed; until then it is shown with `deletedAt` set.
- The config gate checks each component on its own terms. Checks that need
  the whole OpenTelemetry module config - port clashes between receivers, pipelines
  as a whole, components from other workspaces - belong in `otel/snapshot`
  validation (the `evtura-otel-snapshot` skill), not here.

## Docs

Give the user the matching link when it helps; fetch the page when you
need more detail than this skill has.

- https://evtura.ai/docs/features/opentelemetry - what the module does,
  and per-team metrics.
- https://evtura.ai/docs/reference/otel-configs - fields and rules:
  `#components`, `#pipelines`, `#admin-settings`, `#global-settings`,
  `#permissions`.
- https://evtura.ai/docs/limitations/opentelemetry-limits - rules
  pipelines must follow, with best practices.
- https://evtura.ai/docs/limitations/multi-tenancy-limits#opentelemetry -
  what to share between workspaces, and what not to.
