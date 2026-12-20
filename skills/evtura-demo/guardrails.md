# Guardrails

**The point**: each team can change only its own things, and even an owner
can't break what other teams depend on. Every refusal says why.

## Set-up

Nothing to change. Acts as Sam (a member of `sales`), then Walter
(admin of `web`). Nothing here is billed: every attempt is refused
before a workflow would run, and workflows never match deletes.

## Do, expect, check

1. **Sam reads Support's configs.**
   ```sh
   curl -sS -K ../demo/keys/sam.curlrc -w '\nHTTP %{http_code}\n' \
     '<api>/envoy/configs?workspace={{ws:support}}'
   ```
   **Expect** 403 `forbidden`. Sam has roles in `sales` only.
2. **Sam reads web's `www-edge`**, the config their routes attach to.
   `GET <api>/envoy/configs/{{cfg:www-edge}}` with `sam.curlrc`.
   **Expect** 403. They can attach to it (it's shared with `sales`) but can't
   read or change it: sharing allows references, not access.
3. **Sam publishes straight to infra's proxy.** A direct config in `sales`
   with `envoy-infra-0` as its publish target:
   ```sh
   curl -sS -K ../demo/keys/sam.curlrc -w '\nHTTP %{http_code}\n' \
     -X POST -H 'Content-Type: application/json' '<api>/envoy/configs' \
     -d '{"workspace":"{{ws:sales}}","name":"try-direct-to-node","publishTarget":{"targetType":"nodes","nodes":["{{node:envoy-infra-0}}"]},"resources":[{"type":"envoy.config.cluster.v3.Cluster","data":{"name":"try-c","connect_timeout":"1s","type":"STATIC","load_assignment":{"cluster_name":"try-c","endpoints":[]}}}]}'
   ```
   **Expect** 400 at once: "node/s <uuid> do not exist or is not shared for
   referencing". The nodes are shared with `infra` and `web` only. Point
   out that the message is the same for a wrong UUID, so it doesn't mean a
   typo; and that nothing was created (no `queueUuid`).
4. **Walter deletes `www-edge`**, their own config.
   ```sh
   curl -sS -K ../demo/keys/walter.curlrc -w '\nHTTP %{http_code}\n' \
     -X DELETE '<api>/envoy/configs/{{cfg:www-edge}}'
   ```
   **Expect** the delete to be refused while `sales`, `sales-site` and
   `support` are attached. It may come back at once, or as a 202 whose queue
   entry then fails with "in use", naming the attached configs by UUID:
   follow the queue entry (`reference/running-a-step.md`) and translate
   the UUIDs to names. **If it's ever accepted and the queue entry reaches
   `done`, stop and tell the user at once**: the demo has lost its edge
   config, and `make -C ../demo demo/configure` recreates it (billed with the
   AI workflows on). This is the one stop step that would do harm if Evtura
   behaved unexpectedly, so say before running it that Evtura protects
   attached parents ("The owner can't break an attachment" in
   `evtura-envoy-config/reference/attached-configs.md`).

**Check**: four attempts, four refusals, each with its reason in words:
not your workspace; sharing isn't access; not shared for referencing;
others depend on it.

## Try next

- Walter narrows `www-edge`'s sharing to their own workspace, for the same
  reason:
  ```sh
  curl -sS -K ../demo/keys/walter.curlrc -w '\nHTTP %{http_code}\n' -X PATCH \
    -H 'Content-Type: application/merge-patch+json' \
    -d '{"sharing":{"type":"selfWorkspaceOnly"}}' \
    '<api>/envoy/configs/{{cfg:www-edge}}/admin'
  ```
  **Expect** 202, then the queue entry `failed`: "envoy config is in use.
  Referenced by ...", naming `sales`, `sales-site` and `support`. The
  refusal is in the queue, not the 202. Check `.sharing` is unchanged
  (`<api>/envoy/configs/{{cfg:www-edge}}/admin | jq -c .sharing`). If it
  ever reaches `done`, put the sharing back at once (web, sales and support,
  `selectedWorkspaces`) and tell the user it was unexpected.
- Sam reads their own config's admin settings
  (`<api>/envoy/configs/{{cfg:sales}}/admin`): 403. Members can't see
  admin settings at all.

## Put back

Nothing changed. If step 3 ever returned a 202, delete `try-direct-to-node`
as Sam and say that it was unexpected.
