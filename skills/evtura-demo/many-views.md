# Same fleet, many views

**The point**: four teams share two proxies, and each team's dashboard shows
only its own traffic. Evtura works out which config, so which team, every
data point belongs to, and each workspace's metrics go to a metric store of
its own (`prometheus-infra`, `-web`, `-sales`, `-support`) that only that
workspace's writer certificate can write to.

## Set-up

- Open the dashboards side by side: Infra, Web, Sales and Support in the
  "Evtura demo" folder in Grafana (address from
  `make -C ../demo demo/urls`), last 15
  minutes. The folder's **Separation check** dashboard shows the four
  stores in columns: each team's holds one workspace, only its own configs
  and clusters, and none of the proxies' own data.
- Grafana is the only way to the metrics: the stores have no port on the
  host. Each store is a Grafana datasource (**Prometheus (sales)** and so
  on), for queries in Grafana's Explore.
- Acts as nobody in particular: this stop uses the demo's `make` targets,
  which send their changes with the demo's own keys.
- With the AI workflows on, setting and clearing the fault each change
  Sales' attached config: one `web-exposure-policy` run (Sonnet) each,
  billed. Ask first.

## Do, expect, check

1. **Look before changing anything.** Each dashboard has only its own
   routes: Sales sees `sales` and `sales-site`, Support sees `support`, Web
   sees its own `/` and the listener as a whole, Infra sees the proxies.
   Ask the user what they see, or check it with
   `make -C ../demo demo/status` ("Metric
   stores": each store's series and the workspaces in its data).
2. **A fault on Sales' routes only.**
   ```sh
   make -C ../demo demo/fault CONFIG=sales ABORT_PCT=30
   ```
   **Expect** it to return once the change is live on both proxies, usually
   within seconds (tens of seconds with the workflows on). Record it in the
   ledger.
3. **See it.** A few requests:
   `curl -sS -o /dev/null -w 'HTTP %{http_code}\n' -H 'Host: www.example.com' localhost:<envoy http port>/sales/get`,
   run several times. **Expect** roughly 3 in 10 to be 503: the fault filter
   on IT Web's listener answers them before any backend. So on the
   dashboards, which show only what the proxies report:
   - **Sales** shows no 5xx: its dashboard is its backends, and the aborted
     requests never reach them. Its "Requests" panel (requests that reach
     `sales-api`) drops by about 30%, while the 2xx and 5xx shares stay
     flat. The `sales` route's traffic is a wave, so compare with the
     same point of the wave before the fault.
   - **Web**'s front-door row (`www-edge`) shows it: its 5xx share rises,
     and "Faults injected" counts the aborts, without saying on whose
     routes.
   - **Infra** shows it too: "Answered by the edge, not a backend" and
     "Faults injected".
   - **Support** stays flat.
4. **Why**: the fault is a change to Sales' config only (web lists the
   fault filter in `www-edge`'s `configurableHttpFilters`, so each team may
   set it on its own routes), and each team's pipeline gets only its own
   workspace's data from infra's `workspace-connector`. Who sees a fault
   follows who owns the stats: the listener's are IT Web's (`www-edge`),
   the backend clusters' are each team's.

## Put back

```sh
make -C ../demo demo/fault/clear CONFIG=sales
```

Billed with the workflows on. Clear the ledger entry.

## Try next

- `make -C ../demo demo/backend/scale BACKEND=sales-api N=0`: Sales' `/sales`
  goes to 503 `no healthy upstream`, `sales-site` carries on, nobody else
  changes. Put back with `N=2`, or `make -C ../demo demo/reset-scenarios`
  for everything (which also clears faults: billed with the workflows on).
- `make -C ../demo demo/envoy/scale N=1`: a proxy goes away, and every team's
  traffic moves to the other one with no failed requests. Back with `N=2`.
- Traffic shapes: `make -C ../demo demo/traffic ROUTE=support SHAPE=sine RATE=10`.
  `make -C ../demo help` lists every demo target.
