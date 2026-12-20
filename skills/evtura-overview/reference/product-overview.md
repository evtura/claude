# Evtura™ Product Overview

## Contents
- What Evtura™ is
- The resource model
- Resource dependency graph
- Admin settings, sharing, status, versioning
- RBAC / roles

## What Evtura™ is

Evtura™ AI platform is a Go control plane for managing **Envoy proxies**, with
its built-in **Evtura OpenTelemetry module**. It's Raft-clustered (multiple cluster
members stay in sync via `hashicorp/raft`) and PostgreSQL-backed. It
exposes the same functionality through two interfaces that share the same
listener, TLS, and auth: a **REST API** (see
[rest-api.md](rest-api.md)) and an embedded **MCP server** (see
[mcp-server.md](mcp-server.md)). Pick whichever interface fits the task —
they operate on the same underlying resources and enforce the same
authorization rules.

## The resource model

Evtura™ exposes 9 resource types:

- **Users** — not scoped to a workspace (nor are AI providers and global
  workflow definitions and subflows). Has API keys and RBAC role/ACL
  grants.
- **Workspaces** — a top-level container. Every other resource except
  User, AI provider, Workflow definition (global), and Subflow (global)
  belongs to exactly one workspace, set at creation and **immutable
  afterwards**.
- **Certs** — TLS material (cert/key/CA chain).
- **Envoy servers** — the ADS (xDS) endpoint Envoy proxies connect to.
- **Envoy nodes** — a registered Envoy proxy instance.
- **Envoy configs** — bundles of xDS resources (listeners, clusters,
  secrets, etc.) published to specific nodes. A config is `direct`
  (published to the nodes it names) or `attached` (it names another
  workspace's direct config as its parent and adds routes and virtual
  hosts to it, wherever the parent is published).
- **Otel configs** — pipeline components (receivers/processors/exporters/
  connectors/extensions/service pipelines) for the Evtura
  OpenTelemetry module, plus a separate global `settings` singleton.
- **AI providers** — credentials for a Claude account plus the Claude
  models available through it. Global/unscoped, like Users.
- **Validation workflows** — AI-driven gates (`WorkflowDefinition` +
  reusable `Subflow`) on another resource's create/update/delete, built
  as a stage-graph DAG of prompt stages that each run on a chosen AI
  provider model. Can be global or workspace-scoped. A matching change
  is held (`waiting`) until the workflow's run approves or rejects it.

Every one of these has a matching standalone skill with full field tables
and worked examples: `evtura-workspace`, `evtura-cert`,
`evtura-envoy-server`, `evtura-envoy-node`, `evtura-envoy-config`,
`evtura-otel-config`, `evtura-ai-provider`, `evtura-validation-workflow`,
`evtura-user`. There's also `evtura-activation` for activating a
Deployment — until it's activated, a Deployment serves nothing but the
activation routes and answers `503` everywhere else.

## Resource dependency graph

Resources can **reference** each other (e.g. an Envoy config referencing
a Cert). Whether a reference is permitted depends on the referenced
resource's **sharing** setting — see [sharing.md](sharing.md).

| Resource | References | Referenced by |
|---|---|---|
| User | none | — |
| Workspace | none | all other resource types (implicitly, via their `workspace` field), except User, AI provider, and any global Workflow definition/Subflow |
| Cert | Workspace | Envoy servers, Envoy configs, Envoy nodes, Otel configs |
| Envoy server | Workspace, Certs | none |
| Envoy node | Workspace, Certs | Envoy configs |
| Envoy config | Workspace, Certs, Envoy nodes, other Envoy configs | other Envoy configs |
| Otel config | Workspace, Certs, other Otel configs | other Otel configs |
| AI provider | none (unscoped) | Workflow definitions, Subflows |
| Workflow definition | Workspace (optional), AI provider, Subflows it invokes | none |
| Subflow | Workspace (optional), AI provider | Workflow definitions that invoke it |

Deleting, disabling, or narrowing the sharing of a resource that's still
referenced by another is rejected — dependencies are protected in both
directions (create/update of the referencing resource, and
delete/disable/sharing-narrowing of the referenced one).

**Gating is a separate relationship from referencing.** A Workflow
definition's `resourceTypes`/`operations` say which *kinds* of mutation
it evaluates against (e.g. "any Cert create") — that's matched fresh on
every request, not a stored foreign key, and doesn't show up in the
table above. A disabled or deleted definition simply stops matching;
nothing about the gated resource type itself changes. See
`evtura-validation-workflow` for the full mechanics.

## Admin settings, sharing, status, versioning

Every resource has a **base** representation (its own fields) and a
separate **admin** sub-object (REST: `GET`/`PUT`/`PATCH .../admin`; MCP:
`get_admin`/`update_admin`/`patch_admin`) carrying:

- `locked` — resource cannot be modified further, but stays live.
- `disabled` — resource is saved but not applied to the system.
- `sharing` — present on Cert, Envoy node, Envoy config, Otel config, AI
  provider (a 3-value variant — no `selfWorkspaceOnly`, it has no home
  workspace), and Subflow. See [sharing.md](sharing.md). A Workflow
  definition has no `sharing` at all — it carries `appliesTo` instead, a
  different, global-only mechanism (which workspaces a *global*
  definition gates), not a shareability concept.

Almost every mutating endpoint (create/update/delete, and now also
`PATCH`) is **queued** — `202` + `queueUuid` instead of a synchronous
`200`, polled via `GET .../queue/{queueUuid}`. **User is the one
exception**, staying fully synchronous. See
[rest-api.md](rest-api.md)'s "Async queue & PATCH" section for the full
mechanics — this file just flags that it exists.

Every update creates a new **version** (`versionId`, not strictly
sequential — compare relative magnitude, don't assume `+1`). List/get
endpoints and MCP `list`/`get` operations also accept `draft`/
`draftVersion`/`versionID` parameters to inspect a specific historical or
in-progress version. `versionTrigger` on read responses says why a
version was created (`api`, `workspace`, `internal`, `node`).

Most resources also carry read-only **status fields**
(`clusterSyncStatus`, `runtimeStatus`, `publishStatus`,
`connectionStatus`, etc.) reporting cluster-sync and live/running state.
See [status.md](status.md) for the full field-by-field reference — the
field names and shapes are not uniform across resource types, so don't
guess from one resource's shape to another's.

## RBAC / roles

Authorization is enforced identically for REST and MCP: a Casbin-style
policy check against `(username, workspace, resourceType, action)`. The
static role catalog follows one consistent naming pattern per resource:

- **`<resource>-editor`** — `get` + `put` (and, by extension, `patch` —
  see `evtura-user`) on the resource itself only. No create, delete, or
  admin access.
- **`<resource>-manager`** — full CRUD on the resource itself.
- **`<resource>-admin-manager`** — everything `-manager` has, plus access
  to the resource's `/admin` sub-object (`locked`/`disabled`/`sharing`
  or `appliesTo`, depending on the resource).

This applies to `user`, `workspace`, `envoy-server`, `envoy-node`,
`envoy-config`, `otel-config`, `cert`, `ai-provider`, and
`validation-workflow` (one role tier covers both WorkflowDefinition and
Subflow). Two roles break the pattern (no separate admin variant,
since they have no `/admin` sub-object at all): `otel-settings-manager`
and `mcp-server-user`. `ai-model-editor`/
`ai-model-manager` also exist but grant no access: AI models are read
and changed through their AI provider. There are also three
"super roles" spanning every resource type: `all-resources-editor`,
`all-resources-manager`, and `all-resources-admin-manager` — they
bundle the same tier of every role above (AI providers and validation
workflows included), but **not**
`otel-settings-manager` or `mcp-server-user`, which
must be granted explicitly. AI providers, the global validation
workflows and users aren't checked against a single workspace, so only a
grant with `allWorkspaces` gives access to them. Any grant in a workspace
lets the user list and read that workspace (not change it); a
`selectedWorkspaces` grant covers the other resource types, and the
workspace validation workflow routes, in the listed workspaces. Full catalog: see the `evtura-user`
skill's Role catalog table.

**`mcp-server-user`** is a special case worth calling out: it's a coarse
on/off gate for reaching the MCP endpoint at all — it grants **no**
resource permissions by itself. A user with only `mcp-server-user` can
open an MCP session and call `tools/list`, but every actual tool call is
still checked against the same per-resource roles above, exactly as if
they'd called the equivalent REST endpoint. See
[mcp-server.md](mcp-server.md)'s "Two-layer authorization" section.

The bootstrap admin user is seeded with `all-resources-admin-manager`,
`otel-settings-manager`, and `mcp-server-user` — full
access to everything, including MCP. It can't be deleted and its roles
can't change, so its API keys open all of Evtura while they're valid:
keep them for setup and emergencies. Beyond roles, a user can also be
granted a **direct ACL** on one specific `(resourceType, action)` pair
without a full role, for narrower access. Role/ACL grants are managed via
the `user` resource's admin sub-object (`roles[]`/`acl[]` — see the
`evtura-user` skill).

**Access caveats worth telling users** (from the docs' multi-tenancy
limitations, section 7):

- `user-admin-manager`, and `all-resources-admin-manager` for all
  workspaces, can grant any role in any workspace to anyone, themselves
  included, and create API keys for any user but `admin`. In effect they
  have access to every workspace.
- `workspace-*`, `user-*` and `otel-settings-manager` can't be limited
  to some workspaces; they apply to all, including later ones.
- Authors of global validation workflows decide what every workspace may
  change and can read what every workspace holds: treat them as admins.
- A resource in a workspace you can't access answers `403`, a missing one
  `404`, so a UUID tells whether a resource exists. UUIDs are
  identifiers, not secrets.
- A validation workflow's AI can follow instructions hidden in the
  resources it checks (prompt injection). Don't rely on an AI stage alone
  to keep workspaces apart.
