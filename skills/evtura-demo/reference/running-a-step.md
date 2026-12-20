# Running a step

Every feature in this skill is a series of commands. This file is how each
one is written, run, shown and checked.

## Request, then response

For every command:

1. **Show the request**: the command in a `sh` block, ready to copy, and
   one sentence on what to expect.
2. **Offer the choice**: copy it and run it yourself, or have Claude run it.
   Keep it to one line ("Run it yourself, or shall I?"). If the
   AskUserQuestion tool is available, it can be a two-option question:
   **Run it for me** / **I'll copy it**.
3. **Show the response**, exactly as it came back, in a block of its own:
   - if Claude runs it, run the shown command, unchanged;
   - if the user runs it, they use `! <command>` in Claude Code, so the
     response lands in the conversation, or run it in a terminal from this
     repo's root and paste it. Wait for it.
4. **Check it**: one line, does it match what was expected.

Never skip the response, and never summarise it instead of showing it. If
the user would rather not choose each time ("just run them", "I'll run them
all"), do that for the rest of the session until they say otherwise; the
request and response are still both shown.

## Writing the command

- **Run from this repo's root.** Paths into the demo checkout are relative:
  `../demo/keys/sam.curlrc`, `make -C ../demo demo/fault ...`. If the demo
  checkout is elsewhere, use the path the user gave.
- **Act as a user with their curl config.** `-K ../demo/keys/<user>.curlrc`.
  It holds the user's `Authorization` header and the API's CA, so the
  command never contains a key.
- **"SSL certificate problem" with a curl config.** The `.curlrc` files
  were written by an old tools container, which mounted the checkout as
  `/k8s`, so they name the CA as `../k8s/...`. Add
  `--cacert ../demo/build/certs/evtura/api-ca.crt` after `-K` (a later
  option wins), and tell the user to rebuild the tools container and run
  `make deploy` again, which rewrites them. Never edit or print the
  `.curlrc`: it holds the key.
- **Fill in every value.** UUIDs, ports and names are written out, never
  `<sales-uuid>` or `...`. Before the command, say in one line where each
  value came from: "`sales`' workspace UUID, from `evtura-refs.json`". Pages
  write values as `{{ws:sales}}`; those are filled in from
  `../demo/build/demo/evtura-refs.json` before the command is shown.
- **Use the API address from the demo.** The profiles file
  (`../demo/keys/claude.config.json`) names it, as
  `https://localhost:<port>/api/v1/mcp`; the REST base is the same with
  `/api/v1`. Don't assume the port.
- **Use the demo's own kubeconfig** for anything that touches the
  cluster: `kubectl --kubeconfig ../demo/build/kubeconfig ...`. That is the
  host's copy, right for Claude, which runs on the host, even when the user
  runs `make` in the tools container (which uses
  `build/kubeconfig.internal`). `make -C ../demo ...` needs no setting: the
  Makefile sets `KUBECONFIG` to the demo's file itself. The user's own
  `~/.kube/config` doesn't have the demo's context, and its current context
  may be another cluster.
- **No fallback.** If `../demo/build/kubeconfig` doesn't exist, or
  `kubectl --kubeconfig ../demo/build/kubeconfig cluster-info` fails, stop
  and say so in one line: the kind k8s isn't reachable. Point to
  https://evtura.ai/docs/getting-started/demo/troubleshooting#setting-up
  (`make -C ../demo kind/kubeconfig` writes the file again). Never run
  `kubectl` without `--kubeconfig`, and never use the user's default
  kubeconfig instead.
- **No `make`, `kubectl` or `kind` on the host.** The user set up the
  demo with the tools container. Give them the command to run there
  instead: `docker exec -it evtura-demo bash`, then the same command from
  the checkout (the container starts in it), without `-C ../demo`.
- **Show the HTTP status.** End every `curl` with
  `-w '\nHTTP %{http_code}\n'`. Many steps are about a refusal, and the
  status is half the answer. **When the output is piped to `jq`**, write
  the status to stderr instead, `-w '%{stderr}HTTP %{http_code}\n'`:
  otherwise the status line is appended to the JSON and `jq` fails to
  parse it. Don't use `jq -R` to work around it: many replies (Envoy's
  admin API among them) are pretty-printed over many lines, and `-R`
  parses each line on its own.
- **One command per step.** A pipe is fine (`curl ... | jq ...`), as long as
  it's one line the user can paste. No hidden set-up: if a value is needed,
  it's in the command.
- **Merge-patches** need `-H 'Content-Type: application/merge-patch+json'`.
  A merge-patch replaces arrays whole: to add a node to a `publishTarget`,
  send the full new list.

A typical step:

```sh
curl -sS -K ../demo/keys/sam.curlrc -w '\nHTTP %{http_code}\n' \
  'https://localhost:10440/api/v1/envoy/configs?workspace=01a21573-68a8-782b-97f0-07464b766846'
```

## Showing the output

- **Never edit it.** No trimming, no `...`, no reformatting. If it's too
  long to be useful, change the command (a `jq` filter, `?limit=`, `| head`)
  and show the new command with its output. What's shown is always exactly
  what the shown command printed.
- If the output holds a secret, which demo outputs don't, stop and say so
  rather than show it.
- Long but useful JSON is fine with `jq` picking the fields that matter,
  for example `| jq '{name, kind, publishStatus}'`.

## Following a queued change

Most changes answer 202 with a `queueUuid`. A 202 means "accepted for
processing", not "done": several refusals only show up in the queue entry
(for example narrowing a shared config's sharing: "envoy config is in use.
Referenced by ..."). So follow it, with its own command:

```sh
curl -sS -K ../demo/keys/walter.curlrc -w '\nHTTP %{http_code}\n' \
  'https://localhost:10440/api/v1/envoy/configs/<config uuid>/queue/<queueUuid>'
```

(with the UUIDs filled in). Repeat until `status` is final:

| `status` | Meaning |
|---|---|
| `pending`, `processing` | Still going: poll again in a second or two |
| `waiting` | Held by a validation workflow (seconds for Haiku, tens of seconds for Sonnet), or waiting for the cluster to confirm the change or for a snapshot to be validated; `statusMessage` says what it waits for. (Envoy servers, nodes and configs, Otel configs, certs, AI providers and workflow definitions only) |
| `done` | Committed. For Envoy configs, then check `publishStatus` (live on every node) |
| `failed` | Refused; `statusMessage` says why. A workflow's rejection reads "rejected by workflow <name>: <detail>" |
| `error`, `aborted` | Something went wrong or was stopped; quote `statusMessage` |
| `superseded` | A later change to the same resource replaced this one before it applied |

(From `evtura-overview/reference/status.md`, "Queue status".)

Show each poll as its command and output, or, if the user asks for less,
one line per poll ("waiting: running stage review").

## Checking

After each output, say whether it matches what was expected. If it
doesn't, say what differs and the likely reason. Error messages name
resources by UUID: translate them to names from `evtura-refs.json`.

## A 401

`Invalid key in Authorization header` or `Expired API key in Authorization
header` means the key in the curl config may have expired or been
replaced. Don't retry, and don't switch to another key to get past it. Tell
the user, quoting Evtura's message:

> Evtura refused `<user>`'s key: "<message>". The key comes from
> `../demo/keys/<user>.key`, and `../demo/keys/<user>.curlrc` holds the same
> key. Both are written by the demo repo: `scripts/sample-users.sh` for the
> sample users (`scripts/activate-evtura.sh` for admin), which `make deploy`
> and `make activate` run. A key lasts a year, and those runs replace one
> that has less than 30 days left or that Evtura refuses. Run
> `make -C ../demo activate`, then run the same command again.
> (See also https://evtura.ai/docs/getting-started/demo/troubleshooting#setting-up.)

One exception: if the same key works on some Evtura members and not others
(a mix of 401s and successes for the same command), the key is fine and one
member is out of date. Say that instead; the fix is to
restart that member, which the user does in the demo repo.

## No curl config files

If `../demo/keys/<user>.curlrc` doesn't exist, the demo checkout predates
them. Say so, and that `make -C ../demo activate` writes them for admin and
every sample user. Don't build one from the key file.
