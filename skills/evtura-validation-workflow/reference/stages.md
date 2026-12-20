# Stage types, per-stage options, and structural validation

## Contents
- Stage type catalog
- How data flows between stages
- Per-stage options: model, effort, inlined bodies, tools, skills
- Structural validation rules
- Worked example: every feature combined

## Stage type catalog

A `stages[]` array is a discriminated union on `type`. Every stage has
an `id` (unique within the graph) and, except `end`, at least one
forward edge to another stage's `id`.

| Type | Fields | Notes |
|---|---|---|
| `start` | `next`, `output?` | Exactly one per graph. `id` is optional and must be `"start"` if given. `output` is static text handed to `next` as its previous-stage output. |
| `end` | — | Exactly one per graph. `id` is optional and must be `"end"` if given. Reaching it ends the run; the run's result is the **immediately preceding stage's output**, which must be the verdict JSON (see SKILL.md's "The verdict"). |
| `prompt` | `prompt`, `next`, `nextOnError?`, plus the per-stage options below | Runs one AI agentic tool-calling loop. Its final response text is the stage's output. |
| `switchPrompt` | `prompt`, `allowedNexts` (min 1), `nextOnError?`, plus the per-stage options | An AI-driven branch. The stage's response must be JSON `{"next": "<one of allowedNexts>", "output": "<this stage's output>"}`. No `next` field — routing is the AI's choice from the closed `allowedNexts` list. |
| `parallelPrompt` | `branches` (min 2), `waitFor`, `next`, `nextOnError?` | Runs several prompts concurrently. Each branch: `{id, prompt}` plus the per-stage options, `id` unique within the stage. |
| `subflow` | `subflow` (uuid), `next`, `nextOnError?` | Invokes a Subflow as one node — its `start` receives this stage's input, its final output becomes this stage's output. The subflow runs on **its own** provider and model. |
| `parallelSubflow` | `branches` (min 2), `waitFor`, `next`, `nextOnError?` | Runs several subflows concurrently. Each branch: `{id, subflow (uuid)}`. |

`waitFor` (both parallel types) is `{mode, count?}`:

- `all` — every branch must complete.
- `majority` — more than half must complete.
- `count` — `count` branches must complete (`count` required, at least
  1, at most the number of branches).

With `majority` or `count`, once the threshold is met the remaining
branches are **cancelled** and their output discarded.

`nextOnError` routes to another stage when this stage fails; if
omitted, an error ends the run in `error` (which fails the gated
change). It obeys the same DAG rules as any other edge — forward only,
never a retry loop.

There is no fork/join pair, no rule-based switch and no dedicated
human-input stage: fan-out is `parallelPrompt`/`parallelSubflow`,
branching is `switchPrompt`, and a human is consulted from inside any
prompt stage (see SKILL.md's "Questions").

## How data flows between stages

- Each stage receives the previous stage's output as its input.
- Every prompt stage always has a small set of built-in tools, with no
  configuration needed: read the run's state and any earlier stage's
  output (including one branch of a parallel stage), read its own
  output, read the current time, and ask a human a question.
- A stage's system prompt holds its `prompt` and the previous stage's
  id, type and output. Its first message always holds the change's
  resource type, UUID and operation, plus any body you inline
  (`inlineRequestBody`/`inlinePatchBody`). For the change's content it
  needs an inlined body or the Evtura tools you grant it
  (`evturaTools`): a stage granted neither knows only which resource
  changed and how, so the first prompt stage normally needs at least one
  of them.

## Per-stage options

These apply to `prompt` and `switchPrompt` stages and to each
`parallelPrompt` branch.

| Field | Type | Notes |
|---|---|---|
| `model` | string | Overrides the container's default `model` for this stage only. Must be a model id of the container's own provider (the definition's, or the subflow's when the stage is inside a subflow). |
| `effort` | integer 1-5 | Portable reasoning-effort intent, independent of the model. Mapped onto the nearest level the stage's model actually supports — for Claude, 1=low, 2=medium, 3=high, 4=xhigh, 5=max, with ties resolving downward. **Omit** to send no effort at all and let the model use its own default. |
| `inlineRequestBody` | `{enabled, jsonataExpr?}` | Paste the queued change's request body into the stage's first message. Off unless `enabled: true`. For `admin_update_queued` the body is the admin settings. For an `envoy/config` change that involves attached configs, the body comes with `queuedResourceContext` (`parent` for an `attach_` operation; `attached` and `merged` for a change to a parent config), not filtered by `jsonataExpr`. `jsonataExpr` filters the body through a JSONata expression first (checked when the definition is saved) — use it to trim a large body to what the prompt needs. Functions may be defined and called, but only assigned to a variable, called, or passed as the function argument of `$map`, `$filter`, `$reduce`, `$single`, `$sort`, `$each` or `$sift`; a regular expression can only be written directly as the pattern argument of `$contains`, `$split`, `$match` or `$replace`; `~>` must be followed by a function call; a built-in function's name can't be assigned or used as a parameter; a recursive function, `$eval`, or an expression over 64 KiB is refused with 400. |
| `inlinePatchBody` | `{enabled, jsonataExpr?}` | Same, for the change's patch body — the caller's `PATCH`, or the most recent merge patch an earlier stage applied. Only inlined when the change has one. |
| `evturaTools` | array of `{name, defer?, allowedResources?}` | Evtura resource tools this stage may call, beyond the built-ins. Omit for none. See below. |
| `providerTools` | array of `web_search` \| `web_fetch` \| `code_execution` | Provider-hosted tools, by provider-neutral name. |
| `evturaSkills` | array of skill names | Evtura skills to attach to this stage, in addition to any the resource type attaches automatically. Names are the skill names in this plugin (`evtura-envoy-config`, `crafting-envoy-xds`, `evtura-otel-snapshot`, …); an unknown name is rejected on save. |
| `providerSkills` | array of objects | Provider-native skill objects, sent verbatim. For a Claude provider: `{type: "anthropic"|"custom", skill_id, version?}`. |

### `evturaTools`

| `name` | What it does |
|---|---|
| `GetResources` | Read resources of the allowed types by UUID. `versionIdType` picks the version: `latestCommitted` (the default: what the cluster runs), `latest` (the newest version) or `specified` with a `versionId` and exactly one UUID. |
| `ListResources` | List live resources of the allowed types. |
| `GetQueuedResource` | Read the queued change (or queued snapshot) under validation. |
| `PatchQueuedResource` | Apply a merge patch to the queued change, so the workflow can fix it up rather than reject it. Not allowed for snapshot types, and refused in `attach_` runs (another workspace's attached config). |
| `GetResourceAdmins` | Read a resource's admin settings. |
| `Map` | Workflow memory: named key-value maps **shared between runs** in the same scope (every run of a workflow in the workspace, or every global run; the two never cross). Operations `new` (with `skipAutoDestroy: true` the map outlives the run; by default it is deleted when the run that created it ends), `add`, `get`, `update`, `del` (each change names the entry `version` it read, all or nothing) and `destroy`. Include the run's UUID in a map's name to keep it to one run. Not reachable from REST or MCP; don't store secrets. Takes no resource type. |
| `GetOtelSettings` | Read the cluster's otel settings (disabled flag, snapshot selection, settings version, the otel snapshot version the Evtura OpenTelemetry module serves). Global definitions only. Takes no resource type. |

- `allowedResources` lists the resource types the tool may act on
  (`envoy/server`, `envoy/node`, `envoy/config`, `envoy/snapshot`,
  `otel/config`, `otel/snapshot`, `cert`). **Omitted means none**, so
  every tool except `Map` and `GetOtelSettings` must list at least one;
  those two must list none.
- `cert` is read-only here and is shown without its private key.
- `GetResources`, `GetResourceAdmins`, `ListResources` and `Map` take an
  optional `jsonataExpr` that trims the result before the model sees it.
- The built-in `AskHuman` takes a `questions` array (one or more, each
  with its text and `answerType`), so one call asks everything at once;
  an empty array is refused.
- `defer: true` loads the tool lazily — the model finds it through tool
  search when it needs it. Useful when a stage has many tools.

## Structural validation rules

Enforced when a definition or subflow is created or updated, in plain
English:

1. Every stage `id` is unique and non-empty, and contains no `.`
   (reserved for the qualified ids of subflow and branch stages shown
   in run status). Branch ids follow the same rule and are unique
   within their stage.
2. Exactly one `start`, exactly one `end`. `start` and `end` are
   reserved ids — no other stage may use them.
3. Every edge (`next`, `allowedNexts[]`, `nextOnError`) must target a
   real stage `id`.
4. **At most one stage may target `end`** — the graph must converge to
   a single point before finishing.
5. **At most one stage may target any given `switchPrompt` stage** — its
   routing depends on unambiguously knowing which stage's output it's
   evaluating.
6. **No cycles**, including among stages unreachable from `start`.
7. **Everything is reachable from `start`** — an unreached stage is
   rejected.
8. **Everything can reach `end`** — a dead end is rejected.
9. `stages` has **at least 3** entries (start + end + ≥1 stage in
   between).
10. `waitFor.count` is required when `mode` is `count`, at least 1, and
    no more than the number of branches.
11. A **Subflow's own** `stages` may not contain a `subflow`,
    `parallelSubflow` or `parallelPrompt` stage.
12. Tool and skill names must be from the lists above, a `jsonataExpr`
    must compile and pass the function rules above (no recursion, no
    `$eval`), and every `model` must belong to the container's provider.

## Worked example: every feature combined

A definition that inspects an Envoy config change from two angles in
parallel, lets the AI decide whether a deeper review is needed, runs a
shared subflow if so, and finishes with a verdict:

```json
{
  "name": "envoy-config-risk-check",
  "provider": "018f4d2e-a2c3-7d44-8b5f-7e5c9b3d2f16",
  "model": "claude-sonnet-5",
  "resourceTypes": ["envoy/config"],
  "operations": ["create_queued", "update_queued"],
  "stages": [
    { "type": "start", "next": "inspect" },

    { "id": "inspect", "type": "parallelPrompt",
      "branches": [
        { "id": "security",
          "prompt": "Check this Envoy config change for TLS and exposure problems. List findings.",
          "inlineRequestBody": { "enabled": true },
          "evturaSkills": ["crafting-envoy-xds"],
          "evturaTools": [
            { "name": "GetResources", "allowedResources": ["envoy/config", "cert"] }
          ] },
        { "id": "blast-radius",
          "prompt": "Work out which nodes and listeners this change affects. Summarize.",
          "effort": 2,
          "evturaTools": [
            { "name": "GetQueuedResource", "allowedResources": ["envoy/config"] },
            { "name": "ListResources", "allowedResources": ["envoy/node", "envoy/config"] }
          ] }
      ],
      "waitFor": { "mode": "all" },
      "next": "route",
      "nextOnError": "verdict" },

    { "id": "route", "type": "switchPrompt",
      "prompt": "Given the findings so far, reply with JSON {\"next\": \"deep-review\" or \"verdict\", \"output\": \"<one-line reason>\"}. Choose deep-review if any finding is high risk.",
      "allowedNexts": ["deep-review", "verdict"] },

    { "id": "deep-review", "type": "subflow",
      "subflow": "018f4d2e-1a2b-7c33-8d4e-5f6a7b8c9d0e",
      "next": "verdict" },

    { "id": "verdict", "type": "prompt",
      "model": "claude-opus-5",
      "effort": 4,
      "prompt": "Read the earlier stages' outputs. If anything is unclear, ask a human. Reply with only JSON {\"status\": \"approved\" or \"rejected\", \"detail\": \"<why>\"}.",
      "next": "end" },

    { "type": "end" }
  ]
}
```

What this shows:

- `inspect` fans out two prompts; each branch gets only the tools and
  skills it needs. If the stage errors, `nextOnError` skips straight to
  `verdict`.
- `route` is the only stage targeting itself as a switch (rule 5), and
  both of its `allowedNexts` lead on to `verdict`.
- `verdict` is the single stage targeting `end` (rule 4), overrides the
  model and effort for the final judgement, and ends with the verdict
  JSON the gate reads.

Most real definitions are far smaller — the minimal `start → prompt →
end` in SKILL.md's worked example is a complete, valid definition on
its own.
