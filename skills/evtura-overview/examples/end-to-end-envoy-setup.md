# Complete Example: Standing Up a TLS-Terminated Envoy Listener

## Contents
- What this builds
- Checklist
- Step 1: Workspace
- Step 2: Cert
- Step 3: Envoy Server
- Step 4: Envoy Node
- Step 5: Envoy Config (ties everything together)
- Step 6: Verify it's actually live
- Doing the same thing over MCP

## What this builds

A full dependency chain from nothing to a working, TLS-terminated Envoy
listener that routes HTTP traffic to a backend cluster — the same
scenario as the `evtura-envoy-config` skill's
worked example, but shown **from zero**, with every prerequisite
resource created in order rather than assumed to already exist. This is
the pattern to follow whenever a task requires more than one resource:
create in dependency order (see the graph in
[../reference/product-overview.md](../reference/product-overview.md)),
capture each `uuid` from its create response, and feed it into the next
step.

Five resources, in this order: **Workspace → Cert → Envoy server → Envoy
node → Envoy config**. (The Envoy server and Envoy node are independent
of each other — both just need the Workspace — but the Envoy config at
the end needs the Cert and the Envoy node, so those two come first.)

## Checklist

Copy this and check items off as you go:

```
Envoy setup progress:
- [ ] Step 1: Create the Workspace
- [ ] Step 2: Create the Cert (TLS material)
- [ ] Step 3: Create the Envoy server (ADS endpoint)
- [ ] Step 4: Register the Envoy node
- [ ] Step 5: Create the Envoy config (wires Cert + node together)
- [ ] Step 6: Verify status fields show everything live
```

All requests below need `Authorization: Bearer <api-key>` — see
[../reference/rest-api.md](../reference/rest-api.md). Full field
references for each resource are linked per step.

## Step 1: Workspace

Full reference: the `evtura-workspace` skill

```
POST /api/v1/workspaces
{ "name": "sales-main-web", "description": "Workspace for sales main website" }
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

**Every create below is queue-backed the same way** — a `202` with a
`queueUuid`, not the resource itself. Poll `GET <base>/{uuid}/queue/{queueUuid}`
until `status: "done"` before treating a `uuid` from here on as usable
(the remaining steps below omit the poll call for brevity, but it
applies at every one of them — see
[../reference/rest-api.md](../reference/rest-api.md)'s "Async queue &
PATCH" section for the full mechanics). Capture `uuid` — every
remaining step's `workspace` field is this value.

## Step 2: Cert

Full reference: the `evtura-cert` skill

```
POST /api/v1/secrets/certs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "web-tls-cert",
  "cert": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
  "key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
}
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-c4e5-7f66-ad7b-906e1d5f4b38", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

Default sharing is `selfWorkspaceOnly` — fine here, since the Envoy
config in Step 5 lives in the same workspace. If it didn't, you'd need to
widen sharing first; see [../reference/sharing.md](../reference/sharing.md).

## Step 3: Envoy Server

Full reference: the `evtura-envoy-server` skill

```
POST /api/v1/envoy/servers
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "address": "0.0.0.0",
  "port": 18000,
  "tls": { "insecure": true },
  "accessKeys": ["my-envoy-1-key"]
}
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-b3d4-7e55-9c6a-8f6d0c4e3a27", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

`accessKeys` is required (1–10 keys, each 1–128 characters) unless
`disableAccessKeyCheck` is `true`; without either the create is refused
with `400`. The proxy presents one of the keys in its bootstrap's node metadata,
under `accessKeys`.
`port` is 1024–65535 and must be unique across all workspaces.

This is the ADS endpoint an Envoy proxy process dials to receive its
config. Nothing in Evtura™'s data model links a node to this server —
that association happens when the actual Envoy process is configured to
connect to this `address`/`port`, outside this API.

## Step 4: Envoy Node

Full reference: the `evtura-envoy-node` skill

```
POST /api/v1/envoy/nodes
{ "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6", "nodeId": "my-envoy-1" }
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-c9a1-7abc-9e3f-1a2b3c4d5e6f", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

`nodeId` (`"my-envoy-1"`) is what the real Envoy process's bootstrap
config must present as `node.id` when it connects to the server from
Step 3 — separate from this `uuid`, which is Evtura™'s own identifier.

## Step 5: Envoy Config (ties everything together)

Full reference: the `evtura-envoy-config` skill
(same JSON, verified there against Evtura™'s real Envoy protobuf
conversion code).

This is where the Cert (Step 2) and the Node (Step 4) both get used: a
`evtura.v1.Secret.Cert` resource entry resolves the Cert into real TLS
material at snapshot time, a Listener terminates TLS using it and routes
to a Cluster, and `publishTarget.nodes` names the Node as the recipient.

```
POST /api/v1/envoy/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "web-tls-config",
  "publishTarget": { "targetType": "nodes", "nodes": ["018f4d2e-c9a1-7abc-9e3f-1a2b3c4d5e6f"] },
  "resources": [
    {
      "type": "evtura.v1.Secret.Cert",
      "data": { "uuid": "018f4d2e-c4e5-7f66-ad7b-906e1d5f4b38", "name": "web-tls-secret", "usage": "tlsCertificate" }
    },
    {
      "type": "envoy.config.cluster.v3.Cluster",
      "data": {
        "name": "web-backend-cluster",
        "connect_timeout": "1s",
        "load_assignment": {
          "cluster_name": "web-backend-cluster",
          "endpoints": [{ "lb_endpoints": [{ "endpoint": { "address": { "socket_address": { "address": "10.0.0.5", "port_value": 8080 } } } }] }]
        }
      }
    },
    {
      "type": "envoy.config.listener.v3.Listener",
      "data": {
        "name": "web-listener",
        "address": { "socket_address": { "address": "0.0.0.0", "port_value": 443 } },
        "filter_chains": [
          {
            "filter_chain_match": { "server_names": ["example.com"] },
            "transport_socket": {
              "name": "envoy.transport_sockets.tls",
              "typed_config": {
                "@type": "type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext",
                "common_tls_context": {
                  "tls_certificate_sds_secret_configs": [{ "name": "web-tls-secret", "sds_config": { "ads": {}, "resource_api_version": "V3" } }]
                }
              }
            },
            "filters": [
              {
                "name": "envoy.filters.network.http_connection_manager",
                "typed_config": {
                  "@type": "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
                  "stat_prefix": "web",
                  "codec_type": "AUTO",
                  "route_config": {
                    "name": "web-routes",
                    "virtual_hosts": [{ "name": "web-vhost", "domains": ["example.com"], "routes": [{ "match": { "prefix": "/" }, "route": { "cluster": "web-backend-cluster" } }] }]
                  },
                  "http_filters": [{ "name": "envoy.filters.http.router", "typed_config": { "@type": "type.googleapis.com/envoy.extensions.filters.http.router.v3.Router" } }]
                }
              }
            ]
          }
        ]
      }
    }
  ]
}
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-d5f6-7077-be8c-a17f2e605c49", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

Notice the connective tissue: the `evtura.v1.Secret.Cert` entry's
`data.name` (`"web-tls-secret"`) is exactly the name the Listener's
`tls_certificate_sds_secret_configs[].name` references, and the
Cluster's `name` (`"web-backend-cluster"`) is exactly what the route's
`route.cluster` targets. Nothing links these by UUID — Envoy's own
xDS resources reference each other by name, same as in a hand-written
Envoy config.

## Step 6: Verify it's actually live

Creating the Envoy config only means it was *accepted and saved* — check
these to confirm it's actually running:

1. `GET /api/v1/envoy/configs/{uuid}` (the Step 5 uuid) → check
   `publishStatus.activeOnAllNodes`. If `false`, look at
   `publishStatus.details[]` for the Node from Step 4 and its
   `resourceStatus` for which specific resource (Listener/Cluster/Secret)
   is `error` and why.
2. `GET /api/v1/envoy/nodes/{uuid}` (the Step 4 uuid) → check
   `connectionStatus.status`. If not `connected`, the real Envoy process
   hasn't dialed the server from Step 3 yet with the right `node.id` —
   that's an infrastructure step outside Evtura™'s API (start/point the
   actual Envoy binary).
3. `GET /api/v1/envoy/servers/{uuid}` (the Step 3 uuid) → check
   `runtimeStatus.activeOnAllMembers` to confirm the ADS listener itself
   is up.

Full field-by-field meaning of every status above:
[../reference/status.md](../reference/status.md).

## Doing the same thing over MCP

Every step above has the identical shape as an MCP `tools/call` — same
`workspace`/`operation`/`body` structure, just wrapped in JSON-RPC. Step
1, for example:

```json
{
  "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": {
    "name": "workspace",
    "arguments": { "operation": "create", "body": { "name": "sales-main-web", "description": "Workspace for sales main website" } }
  }
}
```

Tool names for the remaining steps: `cert`, `envoy_server`, `envoy_node`,
`envoy_config` — each with `operation: "create"` and the same `body` as
its REST request above. See
[../reference/mcp-server.md](../reference/mcp-server.md) for the
connection details and each resource's own `evtura-*` skill
for each tool's full operation list.
