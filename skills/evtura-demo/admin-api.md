# Admin API you can lock down

**The point**: every proxy's Envoy admin API is reachable through Evtura,
and only by the people who should have it. Web publishes to these proxies,
yet web's admin can't open their admin API.

## Set-up

Nothing to change. Acts as Izzy, then Walter. Background: the proxies keep
their admin API on `127.0.0.1`; infra's `node-admin` config puts a
mutual-TLS listener in front of it on `:9443`, which only Evtura's admin
proxy can get through; and Evtura lets through only users with a role on the
node.

## Do, expect, check

1. **Izzy asks `envoy-infra-0` who it is.**
   ```sh
   curl -sS -K ../demo/keys/izzy.curlrc -w '%{stderr}HTTP %{http_code}\n' \
     '<api>/envoy/nodes/{{node:envoy-infra-0}}/envoy-admin/server_info' | jq -c '{state, version}'
   ```
   (The status line goes to stderr so `jq` gets only the JSON; see
   "Show the HTTP status" in `reference/running-a-step.md`.) **Expect**
   `HTTP 200`, then `"state":"LIVE"` and the Envoy version.
2. **Walter asks the same.** `walter.curlrc`. **Expect** 403
   `forbidden`. Walter's `www-edge` is published to this very proxy, but
   publishing is sharing, and the admin API is RBAC: only infra's roles
   reach it.
3. **Izzy reads something an attacker would want.**
   `.../envoy-admin/stats?filter=downstream_rq_total` with `izzy.curlrc`.
   **Expect** counters per listener; their names start with each config's
   UUID (Evtura rewrites stat prefixes). Explain why access matters: a node's
   stats hold the version gauges Evtura uses to tell which node sent a metric,
   so reading them is reading the node's metrics credential.

**Check**: 200 for Izzy, 403 for Walter, on the same node.

## Try next

- The node's admin settings, as Izzy:
  `<api>/envoy/nodes/{{node:envoy-infra-0}}/admin`. `envoyAdminApiProxy`
  holds the address (`10.96.0.240:9443`), the client certificate Evtura
  presents and the CA it trusts.
- `envoy-infra-1` behaves the same (`{{node:envoy-infra-1}}`).

## Put back

Nothing changed.
