---
name: evtura-validation-workflow
description: Create, read, update, delete Evtura validation workflow definitions and reusable subflows via REST or the MCP tools (validation_workflow, validation_subflow, validation_run and their _global twins), and watch, abort or answer questions for their runs — AI-driven gates on another resource's create/update/delete, built as a stage-graph DAG of prompt stages running on a chosen AI provider and model. Use when the user wants to build/list/update/delete a workflow definition or subflow, design a stage graph (start/prompt/switchPrompt/parallelPrompt/subflow/parallelSubflow/end), find out why a change is held in `waiting`, inspect or abort a run, answer a run's question, or asks how a resource change gets AI-validated before it commits.
---

# Evtura validation workflow

This skill covers the `validation/workflow` resource area — both
`WorkflowDefinition` and `Subflow`, plus the **runs** they produce —
specifically. For what Evtura is, the full resource dependency graph,
RBAC roles, REST auth conventions (base URL, `Authorization: Bearer
<api-key>` header, how to craft a request/response from the spec), and
versioning/status conventions, see the `evtura-overview` skill. For the
async queue + `PATCH` pattern used by every definition/subflow endpoint
below, see `evtura-overview/reference/rest-api.md`'s "Async queue &
PATCH" section.

Everything here is reachable through REST and through Evtura's MCP
server; see "Through MCP" below for the tools.

A validation workflow is an AI-driven gate on another resource's
change: when a queued mutation matches a `WorkflowDefinition`'s
`resourceTypes`+`operations`, that mutation is held (its own queue
entry shows `status: waiting`) while the definition's stage graph runs,
and commits only if the run **approves** it. Definitions are policy
expressed as data (a directed graph of typed stages), not code. This
skill covers two closely-related resources:

- **WorkflowDefinition** — the top-level, triggerable policy: which
  resource types/operations it gates, which AI provider and model its
  stages run on, and the stage graph itself.
- **Subflow** — a reusable stage graph with no trigger of its own,
  invoked from inside a definition to avoid copy-pasting a common
  sequence into every definition that needs it. It carries its **own**
  provider and model.

Both mount at two base paths — pick based on scope:

| Mount | Base path | `workspace` | `appliesTo` |
|---|---|---|---|
| Global | `/api/v1/validation/workflow` | forbidden on create | meaningful (which workspaces this gates) |
| Workspace | `/api/v1/workspaces/validation/workflow` | required on create, immutable | meaningless (400 if supplied) |

A global definition/subflow requires a wildcard-scoped grant; a
workspace one only gates its own workspace.

## Through MCP

Six MCP tools cover this area, one per resource and per base path. The
workspace tool is named for the resource; the global one adds `_global`:

| Resource | Workspace mount | Global mount | Operations |
|---|---|---|---|
| Definitions | `validation_workflow` | `validation_workflow_global` | `list`, `get`, `create`, `update`, `patch`, `delete`, `get_admin`, `update_admin`, `patch_admin`, `list_queue`, `get_queue` |
| Subflows | `validation_subflow` | `validation_subflow_global` | same |
| Runs | `validation_run` | `validation_run_global` | `list`, `get`, `list_questions`, `get_question`, `answer`, `abort` |

They take the same bodies and follow the same rules as the REST endpoints
below, with the same permissions: every `_global` tool needs a role
granted for all workspaces. Which tool needs `workspace`:

- `validation_workflow` / `validation_subflow`: `workspace` for `list`;
  `body.workspace` for `create`; nothing for the `uuid` operations.
- `validation_run`: `workspace` on every operation.
- `validation_run_global`: `workspace` is only an optional `list` filter.
- The `_global` definition and subflow tools take no `workspace`, and a
  `create` body holding one is refused.

Writes to definitions and subflows return a `queueUuid`; poll
`get_queue`. `answer` and `abort` take effect at once. The server also
offers the `evtura://docs/validation_workflow` resource and the
`answer_workflow_question` prompt.

### Answering a waiting question through MCP

1. Find waiting runs: `validation_run_global` with `operation: "list"`,
   `status: "waiting"`. If that's refused, the user has no role for all
   workspaces; use `validation_run` with their `workspace` instead.
2. Note each run's `scope`. A **global** run is read and answered only
   through `validation_run_global`. `validation_run` lists it, but refuses
   its detail, questions and answer. A **workspace** run goes through
   `validation_run` with its own `workspace`, or through
   `validation_run_global`.
3. `list_questions` with the `runUuid`. Show the user each question whose
   `answer` is null: its text, the workflow (`definitionName`), the change
   it holds (`resourceType`, `operation`, `resourceUuid`) and the allowed
   answers (`answerType`).
4. **Answer only with the user's decision, never your own.** The answer
   decides whether their change is applied. Call `answer` with `runUuid`,
   `questionId` (the question's `id`) and `answer` as a string: a number's
   digits, or exactly one of an enum's `values`.
5. A refused answer (already answered, branch cancelled, run no longer
   waiting) leaves the question as it was. Re-read the run instead of
   retrying.

### Explaining a rejected or held change through MCP

1. Take the change's `queueUuid` from its own queue entry (the resource
   tool's `get_queue`), whose `statusMessage` names the workflow.
2. `list` runs with that `queueUuid` (`validation_run` with the workspace,
   or `validation_run_global`).
3. `get` each run: `stages[]` shows every stage's status, input and
   output. The stage before `end` holds the verdict and its `detail`. For
   a global run from the workspace tool, use `validation_run_global`; if
   the user can't, the run's `definitionName` and the queue entry's
   `statusMessage` are all they can see.

To stop a held change instead, `abort` with its `queueUuid`, after
confirming with the user: it ends the run and fails the change.

## Fields

**`WorkflowDefinition`** (required: `name`, `stages`, `resourceTypes`,
`operations`, `provider`, `model`):

| Field | Type | Notes |
|---|---|---|
| `name` | string (1-128) | Need not be unique. |
| `description` | string (1-256) | Optional. |
| `stages` | array, `minItems: 3` | The graph — start + end + ≥1 stage that does something. Must be a valid DAG; see `reference/stages.md`. |
| `resourceTypes` | array of `ResourceType` enum, min 1 | Queued types (`envoy/server`, `envoy/node`, `envoy/config`, `otel/config`) or snapshot types (`envoy/snapshot`, `otel/snapshot`, or both) — never queued and snapshot types mixed. `cert` is refused with 400: certificate changes aren't validated by workflows. (A stage's `allowedResources` may still list `cert`, to let the stage read certs.) |
| `operations` | array, min 1 | For queued types: `create_queued`, `update_queued`, `delete_queued`, `admin_update_queued` (a change to the resource's admin settings) — each gates the change before it commits. For `envoy/config` only, also `attach_create_queued`, `attach_update_queued`, `attach_admin_update_queued`: they run in the workspace of a **parent** config when another config attaches to it (an attached config is created, updated, or enabled), after the attached config's own workspace's workflows (see "Attach operations" below). For `envoy/snapshot` and `otel/snapshot`: `create_queued` only — a snapshot is validated while queued, before it is committed and served (for an Envoy node) or applied (for the Evtura OpenTelemetry module). |
| `provider` | string (uuid) | **Required.** The AI provider every prompt stage in this definition's own graph runs on. See the `evtura-ai-provider` skill. A subflow this definition invokes does **not** inherit it. |
| `model` | string (1-256) | **Required.** The default model for every prompt stage — a model `id` from `provider`'s own model set (e.g. `"claude-opus-5"`). A stage may override it with its own `model`, from the same provider. |
| `workspace` | string (uuid) | Workspace mount only — required, immutable. |

There is no definition-wide tool list — tools and skills are granted
**per stage** (`evturaTools`, `providerTools`, `evturaSkills`,
`providerSkills`; see `reference/stages.md`).

Snapshot definitions: an `envoy/snapshot` stage reads the snapshot under
validation with the `GetQueuedResource` tool and may not list
`PatchQueuedResource` (a snapshot cannot be modified; saving such a
definition is refused). An `otel/snapshot` definition must be global,
and only runs when its `appliesTo` is unset or `allWorkspaces`. See the
`evtura-envoy-snapshot` and `evtura-otel-snapshot` skills.

**Attach operations** (`envoy/config`). When a config in another
workspace (or the same one) attaches to a direct config (see the
`evtura-envoy-config` skill's `reference/attached-configs.md`), the
parent's workspace's definitions for the matching `attach_` operation
run as well, and the change passes only if every run approves:

- `attach_create_queued` when an attached config is created,
  `attach_update_queued` when one is updated,
  `attach_admin_update_queued` when one is enabled. Deleting, disabling,
  locking or unlocking an attached config runs none of them.
- The runs belong to the parent's workspace and use its definition's AI
  provider; the attaching team sees only the verdict and its reason.
- `GetQueuedResource` returns `{op, requestBody, patchBody, parent}`:
  `requestBody` is the attached config as proposed (secrets redacted),
  and `parent` holds the parent as stored, the change and its targets,
  every other attachment, and `merged` - the parent's route
  configurations and listeners with the change applied, each virtual
  host, route and filter chain tagged with its `owner` config. An
  inlined request body carries the same context as
  `queuedResourceContext`, not filtered by `jsonataExpr`.
- `PatchQueuedResource` is refused in these runs: the owner approves or
  rejects, and never edits another team's config.
- The owner's own update of a parent that has attachments also gets
  `attached` and `merged` as context, so one definition can cover both its
  own edits and everyone attaching to it.
- A definition that matches both the attaching workspace's own operation
  and the parent's `attach_` one (a global definition, or one in a
  workspace attaching to its own config) runs once, as the `attach_`
  operation.

`appliesTo`/`locked`/`disabled` are **never accepted on create** —
admin-tier only, set via `.../admin` afterward (see "Admin settings").
A new global definition defaults `appliesTo` to `allWorkspaces`
server-side.

**`Subflow`** (required: `name`, `stages`, `provider`, `model`):

| Field | Type | Notes |
|---|---|---|
| `name` / `description` | string | |
| `provider` | string (uuid) | **Required.** The AI provider this subflow's own prompt stages run on. A subflow declares its own rather than inheriting the invoking definition's, so it's validated when *it* is saved and a parent's validity never depends on its models. |
| `model` | string | **Required.** Default model for this subflow's prompt stages; a stage may override it. |
| `stages` | array, `minItems: 3` | Same DAG rules as a definition's, **plus**: a subflow's own stages may not contain a `subflow`, `parallelSubflow` or `parallelPrompt` stage — nesting is one level only. |
| `workspace` | string (uuid) | Workspace mount only — required, immutable. |

No `resourceTypes`/`operations`/`appliesTo` — a subflow is never
independently triggered.

Read-only, system-generated on both: `uuid`, `versionId`,
`versionTrigger`, `locked`, `disabled`, `clusterSyncStatus`,
`createdAt`, `updatedAt`, `deletedAt`.

## Dependency graph

- **WorkflowDefinition references:** Workspace (optional, scoped mount
  only), an AI provider and one or more of its model ids (`provider`,
  `model`, per-stage `model`), and any Subflow its stages invoke
  (`subflow`/`parallelSubflow` stages).
- **Subflow references:** Workspace (optional, scoped mount only), an
  AI provider and its model ids.
- **Referenced by:** a Subflow is referenced by the definitions that
  invoke it. Nothing structurally references a definition — and note
  that's different from the *gating* relationship: a definition doesn't
  "reference" the resource types listed in `resourceTypes` the way a
  Cert reference works (no delete-blocking in that direction) — it's
  matched at mutation time by `(resourceType, operation, scope)`,
  evaluated fresh on every change. A disabled or deleted definition
  simply stops matching.
- Deleting a Subflow, removing a model id from a provider, or deleting
  or disabling a provider that's still referenced is rejected the same
  way any other reference is — see "Admin settings" below and the
  `evtura-ai-provider` skill.

## REST API

Base path `/api/v1/validation/workflow` (global) or
`/api/v1/workspaces/validation/workflow` (workspace) — identical shape
at both (spec: `openapi/validation.yaml`, plus `openapi/common.yaml`
for shared schemas/params).

**Definitions:**

| Method | Path | Purpose |
|---|---|---|
| GET | `/definitions` | List (`workspace` required at the workspace mount, ignored at global) |
| POST | `/definitions` | Create |
| GET | `/definitions/{uuid}` | Get |
| PUT | `/definitions/{uuid}` | Full replace |
| PATCH | `/definitions/{uuid}` | RFC 7396 merge-patch |
| DELETE | `/definitions/{uuid}` | Delete |
| GET | `/definitions/{uuid}/queue` | List queue entries |
| GET | `/definitions/{uuid}/queue/{queueUuid}` | Get queue entry status |
| GET/PUT/PATCH | `/definitions/{uuid}/admin` | `locked`/`disabled`/`appliesTo` (`appliesTo` global only — 400 on a workspace-scoped definition) |

Every request body may hold only the fields its schema lists; any other field is
refused with 400. That includes `workspace` in a PUT or PATCH (a resource's
workspace never changes) and read-only fields copied from a GET response, such
as `uuid`, `versionId` or `disabled` (admin settings change through `/admin`).
Build an update body from the fields you mean to set, not from a GET response.

**Subflows:** identical shape under `/subflows`, plus `GET/PUT/PATCH
/subflows/{uuid}/admin` (`locked`/`disabled`/`sharing` — no
`appliesTo`, since a subflow is never independently triggered).

**Runs & questions** (read/act directly — not queued):

| Method | Path | Purpose |
|---|---|---|
| GET | `/runs` | List runs; filter by `queueUuid`/`resourceType`/`resourceUuid`/`definitionUuid`/`status` |
| GET | `/runs/{runUuid}` | One run with its full per-stage status |
| POST | `/runs/abort` | Body `{queueUuid}` — abort the active run for that queued change and fail the change |
| GET | `/runs/{runUuid}/questions`, `/questions/{id}` | Questions a stage has asked a human so far |
| POST | `/runs/{runUuid}/questions/{id}/answer` | Body `{answer}` — answer a pending question, resuming the run |

### Every definition/subflow write is queued and validated before it commits

Create/Update are checked before anything is written: first the
structural rules in `reference/stages.md` (a pure graph check), then
that every referenced AI provider, model id and Subflow is live,
enabled and in scope for this definition. A rejected create never
produces a fetchable resource — the queue entry ends `failed` with a
`statusMessage` naming the problem.

### Worked example

Minimal valid definition — `start → prompt → end`:

```
POST /api/v1/workspaces/validation/workflow/definitions
Authorization: Bearer <api-key>

{
  "name": "envoy-server-size-check",
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "provider": "018f4d2e-a2c3-7d44-8b5f-7e5c9b3d2f16",
  "model": "claude-opus-5",
  "resourceTypes": ["envoy/server"],
  "operations": ["create_queued", "update_queued"],
  "stages": [
    { "type": "start", "next": "review" },
    { "id": "review", "type": "prompt",
      "prompt": "Review this Envoy server change for capacity risk. Finish with JSON {\"status\": \"approved\"|\"rejected\", \"detail\": \"<why>\"}.",
      "effort": 2,
      "inlineRequestBody": { "enabled": true },
      "next": "end" },
    { "type": "end" }
  ]
}
```

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-9b1a-7c22-9f3e-6d4b8a2c1e05",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET .../definitions/{uuid}/queue/{queueUuid}` until `done` (a
`failed` structural or reference error names the problem), then `GET
.../definitions/{uuid}` for the live resource. See
[reference/stages.md](reference/stages.md) for every stage type, the
per-stage tools/skills/effort fields, the structural rules, and a full
worked example combining a parallel fan-out, an AI-driven switch, and a
subflow.

## The verdict: how a run approves or rejects a change

The run's result is the output of the stage immediately before `end`,
and it **must be JSON** of the shape:

```json
{ "status": "approved", "detail": "replica count is within limits" }
```

`status` is `approved` or `rejected`; `detail` is optional free text.

- `approved` — the gated change continues (to the next matching
  definition, if any, then commits).
- `rejected` — the gated change fails; its queue entry ends `failed`
  with the workflow's reason.
- Anything else (no JSON, an unknown `status`) — the change fails with
  "returned no valid verdict". Write the last stage's prompt so it
  always ends with that JSON.
- A run that ends `error` or `aborted` also fails the change.

When several definitions match one change they run **one after
another**: global definitions first, then workspace ones, each oldest
first. Every one must approve; the first rejection fails the change.

## Runs & questions

A run is one execution of a definition's graph for one queued change.

- **Finding a held change's run**: take the `queueUuid` from the
  resource's own queue entry (the one showing `status: waiting`) and
  `GET /runs?queueUuid=<it>`. Snapshot runs have no `queueUuid` — they
  carry `snapshotVersionId` instead (the ticket shown in the node's or
  the otel snapshot queue); filter those by `resourceType` and
  `resourceUuid`.
- **Run fields**: `runUuid`, `scope` (`global`|`workspace`),
  `queueUuid` or `snapshotVersionId`, `resourceType`, `operation`,
  `resourceUuid`, `definitionUuid`, `definitionName`, `status`,
  `startedAt`, `finishedAt`. `GET /runs/{runUuid}` adds `stages[]` —
  each with `id`, `type`, `status`, `input`, `output`, timestamps, and
  `branches[]` for the two parallel stage types.
- **Run `status`**: `processing`, `waiting` (paused on a human
  question), `done`, `error`, `aborted`. There is no `pending` — a run
  only exists once started. The `status` filter on `GET /runs` takes
  these same values.
- **Stage `status`**: `pending`, `processing`, `done`, `error`,
  `skipped`, `cancelled`. Branch `status`: `processing`, `blocked`
  (waiting on a question — its `pendingQuestions` are listed inline),
  `done`, `error`, `cancelled` (the stage's `waitFor` threshold was met
  by other branches first).
- **Visibility**: at the workspace URL, `workspace` is required and the
  list includes that workspace's own runs and the global-scoped runs for
  changes to its resources — not global runs for other workspaces'
  changes, or for otel snapshots (which belong to no workspace). A
  **global-scoped run's detail and questions are 403 from the URL of
  the workspace its change is in** (its stages and prompts are the
  admin's validation logic). Any run outside the workspace — another
  workspace's run, or a global run for another workspace's change or an
  otel snapshot — is 404, the same as a run that doesn't exist. The
  global URL shows everything; there, `workspace` is an optional filter
  that selects the same runs as the workspace URL does.
- **Abort**: `POST /runs/abort` with `{"queueUuid": "..."}` aborts
  whichever run is active for that queued change (there is never more
  than one) and fails the change. At the global URL it aborts any run.
  At the workspace URL it aborts only a run for a change to a resource
  in that workspace, or that workspace's own run (for example its
  workflow reviewing another workspace's config attaching to one of its
  configs); any other run answers `404`, like a `queueUuid` with no
  active run, and keeps running. A snapshot run has no `queueUuid`: end
  it by discarding its snapshot item, with `DELETE
  /api/v1/envoy/nodes/{uuid}/snapshots/queue/{ticket}` or `DELETE
  /api/v1/otel/snapshots/queue/{ticket}`.

### Questions (human in the loop)

Any prompt stage may pause to ask a human — there is no dedicated
"manual input" stage type; the AI asks when its prompt tells it to. The
run then sits in `waiting` until every pending question is answered.

- `GET /runs/{runUuid}/questions` lists them in the order asked. Each
  has `id` (sequential within the run, from 1), `stageId`, `question`
  (`text` plus `answerType`: `{type: text|number|enum, values?}`),
  `answer` (null until answered, immutable after), `askedAt`,
  `answeredAt`.
- `POST /runs/{runUuid}/questions/{id}/answer` with `{"answer": "..."}`
  resumes the run. For an `enum` question, answer with one of `values`.
  `409` if the question was already answered or the run has left the
  paused state; `404` if that `id` hasn't been asked yet.
- Answering needs editor-level access for the run's own scope (a
  workspace editor for a workspace-scoped run, a wildcard-scoped editor
  for a global one), because the answer influences whether the gated
  change commits. It follows the same visibility rule as reading the
  question: a global-scoped run's question is answered only at the
  global URL (`403` at the URL of the workspace its change is in, `404`
  at any other workspace URL), and a workspace-scoped run's only through
  its own workspace (`404` from any other). A refused
  answer leaves the question unanswered.

## Admin settings

**Definitions**: `locked`, `disabled`, `appliesTo`
(`{type: allWorkspaces|selectedWorkspaces, selected}`, global
definitions only). PUT is a full replace — omitting `appliesTo` resets
it to `allWorkspaces`. A disabled definition stops matching changes but
isn't deleted. It also holds none of its provider, models or subflows, so
they can be disabled, narrowed or deleted under it; enabling it again
checks each of them like a new reference and is refused (400, naming the
one that fails) until it is usable again.

**Subflows**: `locked`, `disabled`, `sharing` (the standard 4-value
type — see `evtura-overview/reference/sharing.md`) — controls which
workspaces may *reference* (invoke) this subflow, analogous to Cert's
sharing. No `appliesTo` (a subflow is never itself triggered). A disabled
subflow holds neither its provider nor its models; enabling it again
checks the provider like a new reference (including that it is shared
everywhere the subflow is) and is refused (400, naming it) if it fails.

Disabling a subflow is refused while **any** enabled definition uses
it, global or workspace. Narrowing its `sharing` is refused only while a
**workspace-scoped** definition outside the new sharing uses it: a global
definition bypasses the sharing check, so narrowing never breaks it
(the same asymmetry as `evtura-ai-provider`'s admin checks). A disabled
definition is not a dependent. Nothing references a definition, so
disabling one, or narrowing its `appliesTo`, is never blocked.

Subflow sharing: a global subflow starts as `selfWorkspaceOnly`, which
lets only global definitions use it; share it with `selectedWorkspaces`
or `allWorkspaces`, and it can't go back to `selfWorkspaceOnly`. A
subflow can be shared only with workspaces its AI provider is also
shared with; sharing it more widely is refused.

**Locks.** A locked definition or subflow refuses PUT, PATCH and DELETE
with `423` (`resource is locked and cannot be changed`); its admin
settings stay changeable, so it can be unlocked. A **locked workspace**
refuses every change to its workspace-scoped definitions and subflows —
create, PUT, PATCH, DELETE and admin PUT/PATCH — with `423`
(`workspace is locked`); unlock the workspace first. Global definitions
and subflows have no workspace and aren't affected. A change already
queued when either lock is set is refused when it's applied.

## RBAC

Both WorkflowDefinition and Subflow share one resource type,
`validation/workflow` — no separate Subflow role tier. Roles:
`validation-workflow-editor` (get + put, and unusually also post —
aborting a run and answering a question are editor-level actions, and
since `post` can't be scoped to only those sub-paths, editor
incidentally gets `POST /definitions` too), `validation-workflow-manager`
(full CRUD), `validation-workflow-admin-manager` (+ `/admin`). See the
`evtura-user` skill's role catalog. The `all-resources-*` super-roles
include validation-workflow access too: `all-resources-editor` gets
get, put and post (like `validation-workflow-editor`),
`all-resources-manager` everything, and `all-resources-admin-manager`
also `/admin`.

**Global workflow authors are in effect admins of every workspace.** A
global workflow's stages can read any workspace's resources, send them
to the AI provider, patch a change, and approve or reject it, while
workspace users see only that it ran. Grant global workflow roles like
admin access, and review changes to global workflows the same way.

## Before relying on a workflow

- **Every run costs money.** Each AI stage sends requests to the AI
  provider, billed to the account whose key it holds. Ask before you make
  a change that will start runs. To separate billing, give each team its
  own provider.
- **There is no dry run.** A workflow runs only on a real change that
  matches it. Test it on a test workspace first (a workspace workflow
  there, or a global one whose `appliesTo` names only that workspace),
  with one change for each outcome, and widen it once it decides as you
  expect.
- **Approved changes apply at once.** No person sees a change unless a
  stage asks one.
- **Workflow memory (`Map`) is reachable only from workflows.** REST and
  MCP can't show or change it, and anyone who can change a workflow in
  its scope can change its maps. Don't store secrets in it.

Writing good workflows, in short (details at
https://evtura.ai/docs/how-tos/writing-good-workflows):

- One job per stage, and independent checks in the branches of one
  parallel stage.
- A fast model at low effort for fixed rules first; send only the
  changes that pass to a stronger model.
- Give a stage that may fail a `nextOnError` stage where a failure
  shouldn't block.
- Ask a person everything at once, with the right `answerType`.
- State rules exactly, ask for JSON and show its shape, and take the
  time from `GetTime`.
- Narrow `resourceTypes` and `operations`, and trim inputs with
  `jsonataExpr`: every matching change starts a run.
- Try every path more than once: a model can decide differently on
  another run. Disable a workflow rather than delete it.

## Status fields

A definition or subflow has `clusterSyncStatus` plus the generic queue
`status` on `GET .../queue[/...]` — the 8-value variant including
`waiting`. Run-level status is separate and lives on the `/runs`
endpoints (see "Runs & questions" above). The *gated* resource's own
queue entry is where a user usually notices a workflow: it shows
`status: waiting` with the workflow's progress in `statusMessage` while
a run is in flight.

## Docs

Give the user the matching link when it helps; fetch the page when you
need more detail than this skill has.

- https://evtura.ai/docs/reference/validation-workflows - fields,
  `#stages`, `#runs`, `#questions`, `#aborting-a-run`, `#permissions`.
- https://evtura.ai/docs/reference/validation-subflows - subflows and
  their `#sharing`.
- https://evtura.ai/docs/reference/workflow-tools - every tool, and
  `#workflow-memory`.
- https://evtura.ai/docs/how-tos/create-first-global-workflow - a full
  worked example.
- https://evtura.ai/docs/how-tos/writing-good-workflows - shape, models
  (`#choose-the-models`), prompts and testing.
- https://evtura.ai/docs/features/ai - what AI validation does and what
  data goes to the provider.
- https://evtura.ai/docs/limitations/ai-limits - cost, no dry run,
  workflow memory.
- https://evtura.ai/docs/limitations/multi-tenancy-limits#global-validation-workflows
  - why global workflow authors are in effect admins.
