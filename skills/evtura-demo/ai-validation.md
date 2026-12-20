# AI handles the routine work

**The point**: policy written in plain language, checked by a Claude model
on every matching change before it commits. Here, web's policy decides what
other teams may attach to its domain.

## Set-up

1. **Are the workflows on?**
   ```sh
   make -C ../demo demo/ai/status
   ```
   Free. Lines ending `live` mean yes. If they're off, explain what
   `make demo/ai` creates (SKILL.md, "With the AI workflows on"), that it
   needs a Claude Platform API key in `../demo/evtura.env` and is billed, and
   give the user `make -C ../demo demo/ai` to run themselves: after checking
   their key and models (free), it asks once on their terminal, listing all
   five steps and what each costs; yes does them all, no sets up nothing.
   Never run it. Without a key, skip the stop.
2. **Ask before the billed runs.** This stop makes two changes, each one
   `web-exposure-policy` run on Claude Sonnet, billed to the user's Claude
   account. Say what is billed, not how much.
3. Acts as Suzy (the changes), and Amber or Walter (reading the runs).
   `web-exposure-policy` is a workspace workflow in `web`, so its runs are
   web's: Amber and Walter can read them.

## Do, expect, check

1. **Suzy attaches a route outside their area**: `/sales/discount` on
   `www.example.com`.
   ```sh
   curl -sS -K ../demo/keys/suzy.curlrc -w '\nHTTP %{http_code}\n' \
     -X POST -H 'Content-Type: application/json' '<api>/envoy/configs' \
     -d '{"workspace":"{{ws:support}}","kind":"attached","parent":"{{cfg:www-edge}}","name":"try-support-sales-path","resources":[{"type":"evtura.v1.RouteSet","data":{"name":"try-sales-discount","parentVirtualHost":"rc-www/www-vh","routes":[{"match":{"prefix":"/sales/discount"},"direct_response":{"status":200}}]}}]}'
   ```
   **Expect** 202 with a `uuid` and `queueUuid`. Record it in the ledger.
2. **Follow it** as Suzy: `<api>/envoy/configs/<uuid>/queue/<queueUuid>`.
   **Expect** `waiting` for tens of seconds (`statusMessage` shows the run),
   then `failed` with "rejected by workflow web-exposure-policy: Rule 2
   violation ...": Support may attach only under `/support`. Quote the
   detail. Suzy sees the reason in their own queue entry; they can't read the
   run itself. The rejected config leaves nothing behind.
3. **Suzy attaches a route in their area**: `/support/faq`. The same command
   with `"name":"try-support-faq"` and the route set
   `{"name":"try-support-faq","parentVirtualHost":"rc-www/www-vh","routes":[{"match":{"path":"/support/faq"},"direct_response":{"status":200}}]}`.
   **Expect** 202, `waiting`, then `done`: approved.
4. **It's live.**
   `curl -sS -w '\nHTTP %{http_code}\n' -H 'Host: www.example.com' localhost:<envoy http port>/support/faq`.
   **Expect** 200 (the route answers directly).
5. **The runs, as Amber.**
   ```sh
   curl -sS -K ../demo/keys/admin.curlrc '<api>/validation/workflow/runs?queueUuid=<queueUuid>' | jq -c '.items[] | {runUuid, definitionName, status}'
   curl -sS -K ../demo/keys/admin.curlrc '<api>/validation/workflow/runs/<runUuid>' | jq '.stages[] | select(.id == "end") | .output'
   ```
   **Expect** each run's verdict: `status` `rejected` or `approved`, and a
   `detail` naming the route, its owner and the rule. The verdicts are a
   model's judgement: say "should" beforehand, and report what came back.
   The `review` stage's `input` shows what the model was given: the
   proposed config and `merged`, web's route configuration with every route
   tagged with its owner.

## Put back

Delete `try-support-faq` as Suzy
(`-X DELETE <api>/envoy/configs/<uuid>`). Deletes aren't matched by any
workflow, so it's free. Follow it to `done`, check `/support/faq` gives 404
again, and clear the ledger entries.

## Try next

- For the user to run on their terminal (Claude never runs it: it asks
  first, and five runs are billed): `make -C ../demo demo/ai/try`. Five
  changes as Amber, so all three workflows decide (an Envoy server on port
  19000 and an Otel receiver on 5000, each rejected by Haiku; the two
  above; Sales attaching `shop.example.org`, rejected).
- The policy itself: `../demo/overlays/demo/evtura-ai/30-web.json`. Changing
  it is the demo repo's business; `make -C ../demo demo/ai` applies a change.
- The `evtura-validation-workflow` skill, for how stage graphs work.
