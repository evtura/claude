# Status Fields

## Contents
- Cluster sync status (`clusterSyncStatus` / Cert's `syncStatus`)
- Envoy server `runtimeStatus`
- Envoy node connection/snapshot status
- Envoy config `publishStatus`
- Otel config `publishStatus`
- Otel settings `runtimeStatus`
- AI provider — queue status only
- Validation workflow — queue status, plus run status
- Quick reference table

Nearly every resource carries read-only, system-generated status fields
describing how it's doing across the cluster. These fields appear the
same way in both interfaces — a REST `GET` response and an MCP tool's
`get`/`list` output carry identical JSON for these fields — so this
reference applies to both.

There are two distinct questions Evtura™'s status fields answer, and it's
easy to conflate them:

1. **Has this resource's *definition* replicated to every cluster
   member's local state?** (Raft/DB sync — `clusterSyncStatus`, or
   `syncStatus` on Cert.)
2. **Is this resource's *effect* actually live?** (an ADS listener really
   bound to a port, an Envoy proxy really connected, the Evtura OpenTelemetry module
   really running, an xDS resource really accepted by Envoy.) — this is
   what the resource-specific `runtimeStatus`/`publishStatus`/
   `connectionStatus`/etc. fields track.

A resource can be fully synced (1) but not live (2) — e.g. an Envoy
server's address/port/tls config has replicated everywhere, but the ADS
gRPC listener failed to bind on one member because the port is already in
use there. Check both.

## 1. Cluster sync status — `clusterSyncStatus`

Present on User, Envoy server, Envoy node, Envoy config, Otel config, and
Otel settings. **Not** present on Workspace (nothing to sync — a
workspace has no runtime effect of its own) or Cert (see below).

```
ClusterSyncStatus {
  syncedToAllMembers: bool
  details: [ClusterSyncStatusDetail]   // memberId, versionsBehind, errorMessage
}
```

Check `syncedToAllMembers` first; dig into `details` (one entry per
lagging/erroring member) only if it's `false`.

### Cert is the outlier: `syncStatus`, not `clusterSyncStatus`

Cert uses a differently named *and* differently shaped field:

```
SyncStatus {
  appliedTo: int      // members that have applied it
  outOf: int           // total cluster members
  errors: int           // members that errored applying it
  details: [SyncStatusDetail]   // memberId, versionsBehind, errorMessage
}
```

Same underlying idea (has this version reached every member), but don't
assume the aggregate shape matches everything else — there's no
`syncedToAllMembers` boolean here; compare `appliedTo`/`errors` to `outOf`
instead.

## 2. Envoy server — `runtimeStatus`

```
ServerRuntimeStatus {
  activeOnAllMembers: bool
  details: [ServerStatusDetail]   // memberId, status, errorMessage
}
```

`status` is one of `up` / `down` / `error` / `unknown`. `details` is
populated only for members that *aren't* up, so you can see which members
are affected and why. This tracks whether the ADS gRPC listener is
actually bound and serving on each member — separate from
`clusterSyncStatus`, which only says the server's *config* (address,
port, tls, accessKeys) has replicated.

## 3. Envoy node — connection, snapshot-apply, and per-snapshot detail

An Envoy node has three status layers, each answering a different
question:

- **`clusterSyncStatus`** — has the node's own config (nodeId, tls,
  sharing, etc.) replicated cluster-wide.
- **`connectionStatus`** — is the physical Envoy proxy currently
  connected to its Envoy server, over the network:
  ```
  NodeConnectionStatus {
    status: connected | disconnected | error | neverConnected
    connectedAt, disconnectedAt: timestamps
    peerAddress, peerPort: where the connection came from
    errMessage: set when status is error
  }
  ```
  Tracked independently of config application — a connected node can
  still have a failed config apply, and a node that's currently
  disconnected can still be reporting its *last* known apply result.
- **`snapshotApplyStatus`** — did the most recent xDS snapshot pushed to
  this node get accepted:
  ```
  NodeSnapshotStatus {
    status: succeeded | partially_succeeded | failed | unused
    atSnapshotVersion: int64
    message, errMessage: string
  }
  ```
  `unused` means no snapshot has ever been applied to this node.
  `partially_succeeded` means some, but not all, of the referenced Envoy
  configs' resources applied without error — see `configStatus` below for
  which ones.

### Per-snapshot history (`list_snapshots` / `get_snapshot`)

Each historical `NodeSnapshot` returned by these ops carries its own
status trio, distinct from the fields on the Node resource above (which
always reflect the *latest* snapshot):

- **`applyStatus`** (`NodeApplyStatus{status, message, errMessage}`, same
  status enum as `snapshotApplyStatus`) — the apply result for *this
  specific* snapshot.
- **`clusterSyncStatus`** — whether this snapshot record itself has
  replicated cluster-wide.
- **`configStatus`** — per-referenced-Envoy-config breakdown:
  ```
  NodeSnapshotConfig {
    uuid, versionId: which Envoy config + version
    activeCount, errorCount, unusedCount: int64
  }
  ```
  one entry per Envoy config that this snapshot references, counting how
  many of that config's declared xDS resources ended up active, erroring,
  or unused on this node. This is the node-side mirror of an Envoy
  config's own `publishStatus.details[].resourceStatus` (below) — same
  active/error/unused breakdown, organized by node+snapshot instead of by
  config+node.

## 4. Envoy config — `publishStatus`

```
PublishStatus {
  activeOnAllNodes: bool
  details: [PublishStatusDetail]   // one per node, populated for nodes that aren't active
}
PublishStatusDetail {
  node: uuid
  active: bool
  inPublishTargets: bool
  message: string
  resourceStatus: ResourcePublishStatus
}
```

`inPublishTargets: false` means the node used to be in `publishTarget.nodes`
(so its snapshot still carries this config) but has since been removed —
the node's snapshot will be updated to drop it on the next apply.

`resourceStatus` is the per-*declared-resource* breakdown for that one
node:

```
ResourcePublishStatus {
  activeCount, errorCount, unusedCount: int
  details: [ResourcePublishStatusDetail]  // populated for resources that aren't active
}
ResourcePublishStatusDetail {
  name: string     // read from the resource's `data` at write time, e.g. a Listener's `name`
  type: string      // matches resources[].type
  status: active | error | unused | blocked
  message: string   // e.g. Envoy's rejection reason, when status is error
}
```

`blocked` appears on a config other configs are attached to: a resource
attached configs are merged into (a route configuration, say) that Envoy
rejected after one attached config's change. Envoy keeps serving the copy
it last accepted; the attached config whose change was rejected shows the
resource as `error`, and until Envoy accepts a later copy only that
config's changes may touch the resource on that node.

An **attached** config (`kind: "attached"`) has no `publishTarget` of its
own: its `publishStatus` has one entry per node of its parent, showing
its own state there, or why it is left out on that node. See the
`evtura-envoy-config` skill's `reference/attached-configs.md`.

## 5. Otel config (workspace-scoped pipeline component) — `publishStatus`

Otel configs also have a `publishStatus`, but it's a **different,
otel-specific type** — same field name as envoy_config's, different JSON
shape (no per-resource breakdown, since a single otel component doesn't
have Envoy's notion of multiple named sub-resources):

```
PublishStatus {              // otel's, not envoy_config's
  activeOnAllMembers: bool
  details: [PublishStatusDetail]   // memberId, active, errorMessage, snapshotValidationStatus
}
```

An otel config is pushed to every cluster member's Evtura OpenTelemetry module
(not to arbitrary target nodes like an Envoy config), so it's simply
active-or-not per member. Until the otel snapshot carrying the config's
version is committed, `snapshotValidationStatus` is that snapshot
change's status (`queued`, `validating`, `passed`, `failed`, `error`,
`aborted` or `discarded`) and `errorMessage` says why the member does not
run it yet.

## 6. Otel settings (the global OpenTelemetry module switch) — `runtimeStatus`

```
SettingsRuntimeStatus {
  upOnAllMembers: bool
  details: [SettingsRuntimeStatusDetail]   // atSnapshotVersion, memberId, status, errorMessage
}
```

`status` is one of `up` / `down` / `error` / `unknown`. This is otel's
equivalent of Envoy server's `runtimeStatus`: whether the Evtura
OpenTelemetry module is actually running on each cluster
member, as opposed to `clusterSyncStatus` on the same Settings object,
which only says the on/off + `snapshot` config has replicated.

## 7. AI provider — queue status only

An AI provider has no separate runtime/publish status field — just
`syncStatus` (the Cert-shaped `{appliedTo, outOf, errors, details}`
variant, unrelated to model connectivity) plus whatever the queue
entry for its last mutation reports. The provider's models are
validated against the Claude account as a **gate on the commit itself**
(see the `evtura-ai-provider` skill) rather than tracked as a persisted
status field — there's no `validationStatus` anywhere in the schema, and
a failed check shows up as a `failed` queue entry naming the model.

## 8. Validation workflow — queue status, plus run status

A workflow definition or subflow has `clusterSyncStatus` and the queue
entry for its last mutation, nothing more. What a workflow is *doing*
lives on its **runs** — `GET .../runs` and `GET .../runs/{runUuid}`
report each run's `status` (`processing`/`waiting`/`done`/`error`/
`aborted`) and every stage's own status. A run in `waiting` is paused on
a question for a human. See the `evtura-validation-workflow` skill.

The resource a workflow is gating shows it too: that resource's own
queue entry sits in `status: waiting`, with the workflow's progress in
`statusMessage`, until the run approves or rejects the change.

## Quick reference

| Resource | Config-sync field | Runtime/publish field(s) |
|---|---|---|
| User | `clusterSyncStatus` | — |
| Envoy server | `clusterSyncStatus` | `runtimeStatus` — ADS listener up/down per member |
| Envoy node | `clusterSyncStatus` | `connectionStatus` — proxy connected?; `snapshotApplyStatus` — latest snapshot applied? |
| Envoy config | `clusterSyncStatus` | `publishStatus` → per node → `resourceStatus` (active/error/unused per declared resource) |
| Otel config | `clusterSyncStatus` | `publishStatus` — per-member active/error (otel-specific shape, no resource breakdown) |
| Otel settings | `clusterSyncStatus` | `runtimeStatus` — OpenTelemetry module up/down per member |
| Cert | `syncStatus` (not `clusterSyncStatus` — different shape) | — |
| AI provider | `syncStatus` | — (see §7 — model validation gates the commit instead) |
| Validation workflow (definition/subflow) | `clusterSyncStatus` | run `status` on the `/runs` endpoints (see §8) |
| Workspace | none | — |

**Queue status**, on `GET <base>/{uuid}/queue[/{queueUuid}]` (see
`rest-api.md`'s "Async queue & PATCH"), is a separate concept from
every field above — it tracks the *mutation's* progress, not the
resource's live state. It's the 7-value enum
(`pending`/`processing`/`done`/`failed`/`error`/`aborted`/`superseded`)
for Cert, Workspace and the other resources no validation workflow can
hold. Envoy server, Envoy node, Envoy config, Otel config, AI provider
and Validation workflow definitions/subflows add an 8th value,
`waiting` — the change is held while a validation workflow runs.
