# Resource Sharing

Sharing controls whether a resource can be **referenced** by other
resources — including, in some cases, resources in its *own* workspace.
It's distinct from the plain `workspace` field every resource has: that
field says which workspace a resource belongs to (fixed at creation,
never changeable); sharing says who's allowed to point *at* it.

This field appears identically whether you're reading it from a REST
`GET .../admin` response or an MCP `get_admin`/`get_config_admin` tool
call — same JSON shape either way.

Only resources that something else can reference have a `sharing`
setting. Of Evtura™'s 9 resource types, that's **Cert**, **Envoy node**,
**Envoy config**, **Otel config**, **AI provider**, and **Subflow** —
the ones that appear on another resource type's "References" list (see
[product-overview.md](product-overview.md)'s dependency graph).
**Workspace**, **Envoy server**, **User**, and **Workflow definition**
have no `sharing` field: nothing references a Workspace via this
mechanism (every resource's `workspace` field is a separate, mandatory,
single-target relationship, not a shareable one), nothing references an
Envoy server or a User at all, and a Workflow definition is never
itself invoked by another resource — it carries `appliesTo` instead (a
different, global-only mechanism for which workspaces a global
definition gates), not a shareability concept. Don't conflate the two.

Sharing an **Envoy config** is also what lets another workspace attach
to it: an attached config's `parent` must be a direct config shared with
the attaching workspace (see the `evtura-envoy-config` skill). An
attached config's own sharing is always `none`.

## The four sharing types

**AI provider is a partial exception**: it only has **3** of the 4
values below — `none` | `selectedWorkspaces` | `allWorkspaces`, no
`selfWorkspaceOnly` — since a provider is global/unscoped and has no
home workspace to be "self" relative to. Subflow uses the standard
4-value set like Cert/Envoy node/Envoy config/Otel config. See the
`evtura-ai-provider` skill.

Set via `sharing.type` in the resource's admin object (REST
`GET`/`PATCH .../admin`, or MCP `get_admin`/`patch_admin`):

| `type` | Who can reference it |
|---|---|
| `none` | **Nobody** — not even other resources in the same workspace. |
| `selfWorkspaceOnly` | Only resources in the same workspace as this one. **Default** if `sharing` isn't set on creation. |
| `selectedWorkspaces` | Only resources in the workspaces listed in `sharing.selected` (an array of workspace UUIDs). |
| `allWorkspaces` | Resources in any workspace. |

**Gotcha:** `selectedWorkspaces` does **not** implicitly include the
resource's own workspace — the check is a plain membership test against
`sharing.selected`, with no special case for "but this is where the
resource itself lives." If you want same-workspace resources to keep
being able to reference it, you must list its own workspace UUID in
`selected` explicitly, or they'll be locked out too.

`selected` is a list only `selectedWorkspaces` keeps. Changing the type to
anything else drops the list, and the admin settings stop showing it. To go
back to `selectedWorkspaces` later, send the list again: a patch of just
`{"sharing": {"type": "selectedWorkspaces"}}` is refused as an empty
selection.

```json
{ "sharing": { "type": "selfWorkspaceOnly" } }

{ "sharing": { "type": "selectedWorkspaces", "selected": ["<workspace-a-uuid>", "<workspace-b-uuid>"] } }

{ "sharing": { "type": "allWorkspaces" } }

{ "sharing": { "type": "none" } }
```

## Changing sharing on a resource already in use

Narrowing sharing is rejected if it would break an existing reference —
the same "don't break dependencies" rule that applies to deleting or
disabling a referenced resource:

- Switching to `none` fails if *anything* still references the resource,
  regardless of workspace.
- Switching to `selfWorkspaceOnly` fails if any resource in a *different*
  workspace still references it.
- Switching to `selectedWorkspaces`, or changing the list of a resource
  already shared that way, fails (validation error) if `sharing.selected`
  is empty, and fails if any resource in a workspace that isn't in
  `sharing.selected` still references it — including a resource in the
  resource's own workspace, which must be listed to keep its references.
  An update that only changes the list is applied like any other sharing
  change.
- Widening sharing (`selfWorkspaceOnly` → `allWorkspaces`, adding an
  entry to `selectedWorkspaces`, etc.) is always safe — it can only add
  potential referrers, never remove existing ones.

Only an enabled resource counts as a reference here. A disabled one, or
one whose delete is still in progress, holds none of the resources it
references, so they can be narrowed, disabled or deleted under it. When
you enable it again, each of its references is checked as if it were
new; if one no longer passes, the enable is refused with `400` naming
it, and the resource stays disabled until you fix the reference.

## How to grant access via sharing, end to end

Example: a Cert in workspace A needs to be usable by an Envoy server
being created in workspace B.

1. `GET /api/v1/secrets/certs/{uuid}/admin` (REST) or the `cert` tool's
   `get_admin` operation (MCP) — check the cert's current `sharing`.
2. `PATCH /api/v1/secrets/certs/{uuid}/admin` or `patch_admin` — set
   `sharing` to either `allWorkspaces`, or `selectedWorkspaces` with
   workspace B's UUID in `selected` (include workspace A's own UUID too
   if resources in workspace A still need to reference it — see the
   gotcha above). Use `PATCH`: a `PUT .../admin` that sends only
   `sharing` also sets `locked` and `disabled` back to `false`.
3. Now the Envoy server in workspace B can reference this cert's `uuid`.

If the reference is attempted before sharing permits it, the create/update
call fails (REST: 400 with an `Error` body; MCP: a tool error) with a
message naming the resource, e.g. `referred cert <uuid> does not exist or
is not shared for referencing` — the same message whether the UUID is
wrong, the resource was deleted, or sharing simply doesn't permit this
workspace, so don't assume "does not exist" always means a typo.
