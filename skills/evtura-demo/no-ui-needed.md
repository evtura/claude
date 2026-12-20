# No UI needed

**The point**: everything in Evtura is an API, and what each person sees
through it depends on who they are. There's no console to grant access in;
the same request gives each team its own view.

## Set-up

Nothing to change. Acts as Amber, then Izzy, then Sam.

## Do, expect, check

1. **Amber, web's configs.** `admin.curlrc` and `{{ws:web}}` (the command
   below). **Expect** 200 with `www-edge` and `www-backends`, both
   `direct`.
2. **Izzy, which workspaces?** `GET <api>/workspaces` with
   `izzy.curlrc`. **Expect** 200 listing only `infra` (`total` 1): Izzy
   finds their workspace's UUID without being told it.
3. **Izzy, their own workspace.** The step 1 request with `izzy.curlrc`
   and `{{ws:infra}}`. **Expect** 200 with `node-admin`: infra's own config.
4. **Izzy, web's configs.** `izzy.curlrc` and `{{ws:web}}`. **Expect**
   403 `forbidden`: Izzy administers infra, and has no role in web.
5. **Sam, their own workspace.** `sam.curlrc` and `{{ws:sales}}`.
   **Expect** 200 with `sales` and `sales-site`, both `attached`: Sales'
   configs hang off web's `www-edge`.
6. **Sam, web's configs.** **Expect** 403, like Izzy.

**Check**: three users, the same request, three different views; and the
listing always needs `?workspace=` (without it, 400 "workspace query
parameter is required"). Only Amber sees every workspace; Izzy and Sam
each list just their own.

Write the commands as plain `curl` with the status line, for example:

```sh
curl -sS -K ../demo/keys/sam.curlrc -w '\nHTTP %{http_code}\n' \
  '<api>/envoy/configs?workspace={{ws:sales}}'
```

The reply is a page of configs (`items`, `total`). If it's long, add
`| jq -c '{total, names: [.items[]?.name]}'` and change the write-out to
`-w '%{stderr}HTTP %{http_code}\n'`, so the status line still shows and
`jq` gets only the JSON.

## Try next

- The same through Claude: "Use Evtura as Sam", then "what Envoy
  configs can I see?". The MCP shim switches profile (`switch_profile`), and
  Claude answers with Sam's view. That's the "no UI" in practice.
- `make -C ../demo demo/urls` lists every address the demo has; none of them
  is an Evtura console.

## Put back

Nothing changed.
