# Roll back instantly

**The point**: a bad change goes out; the infra team puts every proxy back
on the configuration from before it, in seconds, without waiting for the
team that made it. Then the team fixes its change, and the proxies move
forward again.

## Set-up

- Acts as Sam (the bad change and its fix) and Izzy (the pin).
- Open the Sales dashboard (address from `make -C ../demo demo/urls`), last
  15 minutes.
- With the AI workflows on, Sam's change and their revert are each one
  `web-exposure-policy` run (Sonnet), billed: ask first. Both should be
  approved, since the routes stay under `/sales`, but each waits tens of
  seconds. The pin and unpin are node admin changes, which no workflow
  matches, so the rollback itself is instant and free.
- Make sure the ledger folder exists: `mkdir -p ~/.evtura/claude/plugin/demo`
  (Claude does this itself, unshown).

## Do, expect, check

1. **Note where each proxy is.** As Izzy, for `{{node:envoy-infra-0}}` and
   `{{node:envoy-infra-1}}`:
   ```sh
   curl -sS -K ../demo/keys/izzy.curlrc '<api>/envoy/nodes/{{node:envoy-infra-0}}' | jq -c '{name, servedSnapshotVersion}'
   ```
   Record both versions in the ledger: they're the rollback targets.
2. **`/sales` works.**
   `curl -sS -o /dev/null -w 'HTTP %{http_code}\n' -H 'Host: www.example.com' localhost:<envoy http port>/sales/get`
   (the port from `demo/urls`, 10444 by default). **Expect** 200.
3. **Sam's bad change**: `/sales` now goes to a cluster with no backends.
   One command saves their config as it was (for the fix) and sends the
   change:
   ```sh
   curl -sS -K ../demo/keys/sam.curlrc '<api>/envoy/configs/{{cfg:sales}}' \
     | tee ~/.evtura/claude/plugin/demo/sales-before.json \
     | jq -c '{resources: ((.resources | map(if .type == "evtura.v1.RouteSet" then .data.routes |= map(if .route then .route.cluster = "sales-nowhere" else . end) else . end)) + [{type: "envoy.config.cluster.v3.Cluster", data: {name: "sales-nowhere", type: "STATIC", connect_timeout: "1s", load_assignment: {cluster_name: "sales-nowhere", endpoints: []}}}])}' \
     | curl -sS -K ../demo/keys/sam.curlrc -w '\nHTTP %{http_code}\n' -X PATCH \
         -H 'Content-Type: application/merge-patch+json' -d @- '<api>/envoy/configs/{{cfg:sales}}'
   ```
   **Expect** 202. Follow the queue entry to `done` (with the workflows on,
   `waiting` first), then `publishStatus.activeOnAllNodes: true`. Record
   the change in the ledger with `before` = the saved file.
4. **`/sales` breaks.** The step 2 command. **Expect** 503 (`no healthy
   upstream`). On the dashboard, Sales' 5xx rises within a scrape or two;
   Support's and Web's don't.
5. **Izzy rolls back.** For each node, pin the version from step 1:
   ```sh
   curl -sS -K ../demo/keys/izzy.curlrc -w '\nHTTP %{http_code}\n' -X PATCH \
     -H 'Content-Type: application/merge-patch+json' \
     -d '{"snapshot":{"mode":"specified","version":<version from step 1>}}' \
     '<api>/envoy/nodes/{{node:envoy-infra-0}}/admin'
   ```
   **Expect** 202, then the queue entry `done` within seconds. Record each
   pin in the ledger.
6. **Check the rollback.** The step 1 command again: `servedSnapshotVersion`
   equals the pin on both nodes. The step 2 command: 200. On the dashboard,
   Sales' 5xx drops back. Explain: Sam's change is still the newest version
   in Evtura; the proxies just aren't served it.

## Put back

1. **Sam fixes their config**, from the saved copy:
   ```sh
   jq -c '{resources}' ~/.evtura/claude/plugin/demo/sales-before.json \
     | curl -sS -K ../demo/keys/sam.curlrc -w '\nHTTP %{http_code}\n' -X PATCH \
         -H 'Content-Type: application/merge-patch+json' -d @- '<api>/envoy/configs/{{cfg:sales}}'
   ```
   Billed with the workflows on (ask). Follow it to `done`.
2. **Izzy unpins** both nodes: the step 5 command with `-d '{"snapshot":null}'`.
   (Patching `{"snapshot":{"mode":"latest"}}` would keep the old `version`
   and be refused; `null` is the unpin.)
3. **Check**: both nodes on a version newer than the pin, `/sales` 200.
   Clear the ledger entries, and delete `sales-before.json`.

Do the fix before the unpin: unpinning first would serve the broken
version again until the fix lands.

## Try next

- Pin only `envoy-infra-0`: about half of `/sales` requests fail (the two
  proxies share the traffic), and the dashboard shows it per proxy.
- A node's history: `<api>/envoy/nodes/{{node:envoy-infra-0}}/snapshots?limit=5`,
  each version with the config that created it (`createdByConfigUuid`).
