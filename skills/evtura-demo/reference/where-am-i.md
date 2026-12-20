# "Where am I?"

One short report at the start of a session, and whenever the user asks.
These are Claude's own background reads: run them without asking, and
report the result in a few lines. If the user wants to see them, they're
ordinary commands (see `running-a-step.md`).

`{{...}}` values come from `../demo/build/demo/evtura-refs.json`; `<api>` is
the REST base from `../demo/keys/claude.config.json`
(`https://localhost:10440/api/v1` by default).

## The checks

1. **The demo checkout and the demo.** `../demo/build/demo/evtura-refs.json`
   exists. If it doesn't, the demo isn't set up: say that nothing can be
   shown until it is, and point to
   https://evtura.ai/docs/getting-started/demo/set-up (an Activation Code
   in `evtura.env`, then `make kind/create deploy`; the demo is the
   default).
   If `../demo` itself isn't there, ask where the checkout is.
2. **Cluster access.** `../demo/build/kubeconfig` exists, and
   `kubectl --kubeconfig ../demo/build/kubeconfig cluster-info` answers.
   If not, see "No fallback" in `running-a-step.md`.
   Without cluster access, the traffic and fault checks below can't run:
   say that in the status line only if the user picks a feature that needs
   the cluster (Many views).
   Then `make -C ../demo kind/check-ports`, silent when all is well. If it
   stops, show its message: it names each setting and the port the
   cluster really has. The fixes are in
   https://evtura.ai/docs/getting-started/demo/troubleshooting#setting-up
   (a kind cluster keeps the ports it was created with).
3. **Curl configs.** `../demo/keys/{admin,izzy,walter,sam,suzy}.curlrc`
   exist. If not, see "No curl config files" in `running-a-step.md`.
4. **Activation and the admin key.**
   `curl -sS -K ../demo/keys/admin.curlrc -w '\nHTTP %{http_code}\n' <api>/activation`
   should say `"state":"active"`. A 401 is the key message in
   `running-a-step.md`; a 503 means the deployment isn't activated (see the
   `evtura-activation` skill).
5. **The nodes.** For each of `{{node:envoy-infra-0}}`, `{{node:envoy-infra-1}}`:
   `curl -sS -K ../demo/keys/admin.curlrc <api>/envoy/nodes/<uuid> | jq -c '{name, connection: .connectionStatus.status, servedSnapshotVersion, applied: .snapshotApplyStatus.status}'`.
   Healthy: `connected`, `succeeded`. Then
   `<api>/envoy/nodes/<uuid>/admin | jq -c .snapshot`: `null` or
   `{"mode":"latest"}` is normal; `{"mode":"specified",...}` is a pin left
   behind (rollback), so report it.
6. **The configs.** For each workspace (`{{ws:infra}}`, `{{ws:web}}`,
   `{{ws:sales}}`, `{{ws:support}}`):
   `curl -sS -K ../demo/keys/admin.curlrc '<api>/envoy/configs?workspace=<uuid>' | jq -c '[.items[] | {name, kind, activeOnAllNodes, locked, disabled}]'`.
   Every seeded config should be `activeOnAllNodes: true`, not locked or
   disabled. Names not in the refs file are someone's additions: match them
   against the ledger.
7. **The AI workflows.** `make -C ../demo demo/ai/status` (free). Lines with
   `live` mean they're on: put that first in the report, with "some changes
   now wait for a Claude model and are billed to your Claude account". No
   workflows: say the AI feature needs `make -C ../demo demo/ai`,
   which the user runs.
8. **Scenarios left on.** `make -C ../demo demo/traffic/show` for traffic
   shapes. Faults: a config whose routes carry
   `typed_per_filter_config["envoy.filters.http.fault"]`, which is what
   `make demo/fault` sets (`scripts/demo.sh`, `fault`).
   `make -C ../demo demo/status` lists them as "fault: ..." per config.
   Report any. `make -C ../demo demo/reset-scenarios` clears every scenario,
   and `demo/fault/clear` clears only the faults. Both change attached
   configs, so with the AI workflows on, they're billed.
9. **Keys close to expiry.** For each sample user,
   `curl -sS -K ../demo/keys/admin.curlrc <api>/users/<user>/api-keys | jq -c '.[] | {uuid, expiresAt}'`,
   and pick the key whose `uuid` is in `../demo/keys/<user>.key.uuid`. Under
   30 days left: "the next `make deploy` or `make activate` replaces it".
10. **The ledger.** `~/.evtura/claude/plugin/demo/ledger.json`: open changes
   (with their feature), the last feature and step reached. If its `deployment`
   doesn't match this deployment's API URL, report it and set it aside.
   If objects it lists are gone (after `make demo/reset`), clear those
   entries.

## The report

Two lines: the status, then the question. When everything is fine:

> Demo status is good.
> What would you like to explore: AI validation, Guardrails, Admin API, Rollback, Many views, or No UI needed?

- **Only problems get words.** If something needs the user (Evtura not
  active, a node disconnected, a config not live, a pin or fault left
  behind, a key about to expire), replace "good" with one short line naming
  it and the fix, for example "Demo status: envoy-infra-0 is still pinned
  to snapshot 19 from rollback. Unpin it?".
- **Don't list what was fine**: no per-node, per-config or per-key lines,
  no "not checked" items, no last position, no AI-workflow note. Billing is
  said once the user picks a feature (SKILL.md, "What would you like to
  explore?").
- Give the details only if the user asks ("what's the status?", "details").
