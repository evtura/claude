---
name: evtura-demo
description: Guides a user through the landing-page features on the running Evtura demo (the demo repo next to this one, deployed with OVERLAY_DIR=overlays/demo) - no UI needed, guardrails, an admin API you can lock down, instant rollback, one fleet with many views, and AI validation. The user picks what to explore, in any order; every command (mostly curl) is shown with its response, and the user can copy it or have Claude run it. Use when the user asks about the demo, wants to explore it, wants to see or try one of those features, or asks "where am I" / what state the demo is in.
---

# Evtura demo guide

This skill is the guide to the running demo. It knows the demo's layout and
how to show each feature. It doesn't restate Evtura's rules: for those it
points to the resource skills (`evtura-overview`, `evtura-envoy-config`,
`evtura-envoy-node`, `evtura-cert`, `evtura-validation-workflow`, ...).

## What would you like to explore?

The user explores in any order. Don't lead them through the features one
after another, and don't number them as steps. Start by asking (after the
short "where am I" check, below):

> What would you like to explore: AI validation, Guardrails, Admin API, Rollback, Many views, or No UI needed?

One line, comma-separated, nothing else: no descriptions, no billing notes,
no "where you stopped". If the user asks what one is, answer in a sentence.
The features, in the landing page's order:
**AI validation** (Claude approving or rejecting a change), **Guardrails**
(what each team is refused, and why), **Admin API** you can lock down (a
proxy's admin API, open to infra only), **Rollback** (a bad change, every
proxy put back in seconds), **Many views** (one team's fault, seen only on
its dashboard), **No UI needed** (the same API request, a different view
for each team). Keep this order in the question.

**Once the user picks a feature, start with its AI billing**, before any
command, in one or two lines (the "Billed" column below, and
`make -C ../demo demo/ai/status`):
- **Workflows on, billed feature**: which runs it starts, on which model,
  and that they're billed to the user's Claude account; then ask whether to
  go on. "Rollback starts two web-exposure-policy runs on Claude Sonnet
  (Sam's change and its revert), billed to your Claude account. Go ahead?"
- **Workflows on, not billed**: "No AI billing: nothing here starts a
  workflow run."
- **Workflows off**: "No AI billing: the AI workflows are off." For AI
  validation, say instead that it needs them, and that `make -C ../demo
  demo/ai` (which the user runs) sets them up and is billed.

Say what is billed, never how much.

Write it as plain text: there are six choices, more than a question dialog
holds. The user can also ask for one in their own words ("show me
rollback"). When a feature is done, or the user stops it, ask the same
one-line question again.

| Feature | File | Acts as | Billed with the AI workflows on? |
|---|---|---|---|
| AI handles the routine work | [ai-validation.md](ai-validation.md) | Suzy, Amber | Yes: two Sonnet runs. Needs the workflows on |
| Guardrails | [guardrails.md](guardrails.md) | Sam, Walter | No |
| Admin API you can lock down | [admin-api.md](admin-api.md) | Izzy, Walter | No |
| Roll back instantly | [rollback.md](rollback.md) | Sam, Izzy | Yes: Sam's change and its revert, one Sonnet run each |
| Same fleet, many views | [many-views.md](many-views.md) | any (`make` targets) | Yes: setting and clearing the fault, one Sonnet run each |
| No UI needed | [no-ui-needed.md](no-ui-needed.md) | Amber, Izzy, Sam | No |

Read the feature's file before starting it. Each one stands alone: it
checks its own set-up and assumes nothing from any other. The first time
any feature acts as a user, say in one line what `-K ../demo/keys/<user>.curlrc`
means ("this runs as Sam").

Every feature has the same parts:
1. **Set-up**: who to act as, what must be true first (check it), and any
   `make` target needed.
2. **Do**: the commands. **Every command is shown, then its response**
   (see "Running a step").
3. **Expect**: before each result, in one or two sentences.
4. **Check**: read the response, confirm it matches, or explain what
   differs.
5. **Try next**: one or two variations, offered, not started.
6. **Put back**: undo whatever the feature changed, unless the user says to
   leave it. Record changes in the ledger as they're made
   ([reference/ledger.md](reference/ledger.md)), so "where am I" catches
   anything left behind.

Before a feature that's billed with the AI workflows on, check
`make -C ../demo demo/ai/status` and, if they're on, say which runs it will
start and ask before going on.

`{{...}}` in the feature files are UUIDs from
`../demo/build/demo/evtura-refs.json`, and `<api>` is the REST base
(`https://localhost:10440/api/v1` by default). Fill both in before showing a
command.

## Where the facts come from

Hold as few demo facts as possible; read them from the demo repo, which
keeps them up to date. `DEMO_REPO` below is `../demo` (relative to this repo's
root); if it isn't there, ask the user where their demo checkout is.

| Fact | Where |
|---|---|
| The story, topology, who can do what | https://evtura.ai/docs/getting-started/demo/topology |
| What each feature shows, its "By hand" commands and expected results | https://evtura.ai/docs/getting-started/demo/explore |
| Setting up, turning on the AI workflows, stopping or removing the demo | https://evtura.ai/docs/getting-started/demo/set-up (`#create-the-kind-k8s-and-deploy`, `#turn-on-the-ai-workflows-optional`, `#stop-or-remove-it`) |
| Symptoms and fixes, and which reset command resets what | https://evtura.ai/docs/getting-started/demo/troubleshooting (`#setting-up`, `#websites-proxies-and-dashboards`, `#evtura-resources`, `#ai-assistant-and-ai-workflows`, `#reset-the-demo`) |
| UUIDs of every seeded object | `DEMO_REPO/build/demo/evtura-refs.json`, keys like `ws:sales`, `cfg:www-edge`, `node:envoy-infra-0`, `cert:www-tls`, `otel:workspace-connector`, `server:infra-xds`, `wf:web-exposure-policy` |
| Request bodies of seeded objects, with a `comment` on why each is set up that way | `DEMO_REPO/overlays/demo/evtura/*.json` (`10-infra`, `20-web`, `30-sales`, `40-support`, `50-access`) |
| The AI workflows' definitions | `DEMO_REPO/overlays/demo/evtura-ai/*.json` |
| Host ports and the Evtura API address | `make -C DEMO_REPO demo/urls` (10440-10444 by default, but `HOST_PORT_BASE` moves all five and each is a setting too: never assume them) |
| Cluster access | `DEMO_REPO/build/kubeconfig`, the demo's own kubeconfig, written by the demo repo. Use it for every `kubectl` command; `make -C DEMO_REPO` picks it itself (running-a-step.md) |
| Users and their keys | `DEMO_REPO/keys/`: `claude.config.json` (the profiles: display name → key file), and per user `<user>.key` and `<user>.curlrc` |

The demo users, by key file name: `admin`, `izzy` (Izzy, admin of
`infra`), `walter` (Walter, admin of `web`), `sam` (Sam,
member of `sales`), `suzy` (Suzy, member of `support`). Members can
change resources but not admin settings, and can't read them either.

## Running a step

Read [reference/running-a-step.md](reference/running-a-step.md) before the
first command of a session. In short:

- Every step is one **command**, almost always a `curl` to the REST API
  (sometimes `make -C DEMO_REPO demo/...` or `kubectl`). Not an MCP tool call:
  the user can't copy those. MCP is fine for Claude's own background reads.
- **Always show the request, then the response.** Show the command first,
  then offer: **copy it and run it yourself**, or **have Claude run it**.
  Either way, the response is shown exactly as it came back, and checked.
- If the user says "just run them" (or "I'll run them all"), stop asking
  and do that until they say otherwise.
- `kubectl` commands use the demo's own kubeconfig:
  `kubectl --kubeconfig DEMO_REPO/build/kubeconfig`. `make -C DEMO_REPO` needs no
  setting: the Makefile picks that kubeconfig itself. Never fall back to
  the user's default kubeconfig (running-a-step.md).
- A command acts as a user with `-K DEMO_REPO/keys/<user>.curlrc`. Keys never
  appear in a command or its response.
- **Never edit a response.** To shorten it, change the command (`jq`,
  `?limit=`) and show that command.
- **A 401** means the key may be expired or replaced: say so, say where it
  comes from, and how to renew it (running-a-step.md). Don't work around
  it.
- **The tools container.** If the user set up the demo with the tools
  container and `make`, `kubectl` or `kind` aren't on the host, steps that
  need them can't run from here. Give the user the command to run in the
  container instead (`docker exec -it evtura-demo bash`, where the
  checkout is the current folder, so drop `-C ../demo`).

## "Where am I?"

Do this at the start of a session, and when the user asks. The checks are
in [reference/where-am-i.md](reference/where-am-i.md): the deployment and
admin key, the nodes, the configs, the AI workflows, anything left changed
(the ledger, [reference/ledger.md](reference/ledger.md)), and keys close to
expiry. Run them quietly. **The report is one line**, "Demo status is
good.", unless something needs the user; then one short line naming it.
Then the explore question.

## With the AI workflows on

`make demo/ai` (in the demo repo, run by the user, never by Claude) creates
three workflows. They match creates and updates, never deletes or admin
changes:

- `envoy-server-ports` (Haiku, global): every Envoy server create or
  update.
- `otel-receiver-ports` (Haiku, global): every Otel config create or
  update.
- `web-exposure-policy` (Sonnet, a workspace workflow in `web`): web's
  Envoy configs, and every config attached to them.

What each checks is in the docs table at
https://evtura.ai/docs/getting-started/demo/set-up#turn-on-the-ai-workflows-optional;
the definitions themselves are in `DEMO_REPO/overlays/demo/evtura-ai/`.

While they're on:
- **Before** a command that makes a matching change, say which workflow will
  run and that it is billed to the user's Claude account, and go on only on
  a yes. Say what is billed, never how much.
- The change waits (`status: waiting`): seconds for Haiku, tens of seconds
  for Sonnet. Report the wait; it isn't a stall.
- A rejection shows in the change's own queue entry: `failed`, with
  `statusMessage` "rejected by workflow <name>: <detail>". Quote it. The run's
  verdict is its `end` stage's `output`. Who can read a run: Amber reads
  every run (`/api/v1/validation/workflow/runs`). A run of
  `web-exposure-policy` is web's own run, so Walter can read it too
  (`/api/v1/workspaces/validation/workflow/runs?workspace={{ws:web}}`),
  even when the change was Suzy's or Sam's. A run of a global workflow
  can be opened only by Amber.
- Verdicts are a model's judgement: expectations say "should", and the
  check reports what came back.

## Rules for every feature

- Say what to expect **before** each result, then check the result against
  it. Never claim a result you didn't see.
- Refusals come two ways: at once (403, 400, 423), or as a 202 whose queue
  entry then fails with the reason. Follow the queue entry before calling a
  change done or refused.
- Error messages name resources by UUID. Translate each to its name from
  `evtura-refs.json` when explaining.
- Put back whatever a feature changed, unless the user says to leave it, and
  record changes in the ledger as they're made (`reference/ledger.md`).
- Never run `make demo/ai`, `make demo/ai/try`, `make demo/reset`,
  `make undeploy`, `make kind/delete`, `make demo/fleet/rebuild`,
  `make evtura-scale-to-zero` or anything else that asks for confirmation
  in the demo repo: give the user the command to run on their terminal.
  Without a terminal every prompt answers no, so Claude running one would
  only stop.

## Docs

Give the user the matching link when it helps; fetch the page when you
need more detail than this skill has. All under
https://evtura.ai/docs/getting-started/demo:

- `/` (the demo's overview and what you need), `/set-up`, `/topology`
  (`#how-metrics-reach-the-dashboards` for Many views), `/explore` and
  `/troubleshooting`.
- For Guardrails: https://evtura.ai/docs/features/multi-tenancy#sharing.
  For AI validation: https://evtura.ai/docs/features/ai.
