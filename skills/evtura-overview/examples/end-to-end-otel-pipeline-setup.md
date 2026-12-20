# Complete Example: Standing Up a TLS-Secured Otel Metrics Pipeline

## Contents
- What this builds
- Checklist
- Step 1: Workspace
- Step 2: Cert (for TLS on the receiver)
- Step 3: Otel receiver (mutual TLS, naming the cert)
- Step 4: Otel exporter
- Step 5: Otel processor (optional)
- Step 6: Service pipeline (wires everything together)
- Step 7: Verify it's actually live
- Doing the same thing over MCP

## What this builds

A full dependency chain from nothing to a working OpenTelemetry metrics
pipeline: a TLS-terminated `otlp` receiver, a `batch` processor, an
`otlp` exporter, and a `servicePipeline` component wiring the three
together — the same pipeline shape as
the `evtura-otel-config` skill's
worked example, but shown **from zero**, and additionally demonstrating
the one cross-domain feature that example only mentions in passing:
giving the receiver real TLS by naming an Evtura™ Cert in its `tls`
block (`evtura_cert`, `evtura_client_ca`). Evtura™ hands the cert's
material to the Evtura OpenTelemetry module itself; nothing is written to disk, and when
the cert is rotated the configs that use it are rebuilt, so the receiver
picks up the new material on its own. A snapshot pinned earlier keeps
the material it was built with (see the `evtura-cert` skill).

Four resources after the workspace, in this order: **Cert → receiver →
exporter → processor → service pipeline**. The receiver and exporter
only need the cert (for TLS) and the workspace; the service pipeline at
the end needs all three components' UUIDs.

## Checklist

Copy this and check items off as you go:

```
Otel pipeline setup progress:
- [ ] Step 1: Create the Workspace
- [ ] Step 2: Create a Cert
- [ ] Step 3: Create the otlp receiver (naming the cert in its tls block)
- [ ] Step 4: Create the otlp exporter
- [ ] Step 5: Create the batch processor (optional)
- [ ] Step 6: Create the servicePipeline wiring receiver+processor+exporter
- [ ] Step 7: Verify status fields show everything live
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

**Every create/update below is queue-backed the same way** — a `202`
with a `queueUuid`, not the resource itself. Poll
`GET <base>/{uuid}/queue/{queueUuid}` until `status: "done"` before
treating a `uuid` from here on as usable (the remaining steps below
omit the poll call for brevity, but it applies at every one of them —
see [../reference/rest-api.md](../reference/rest-api.md)'s "Async
queue & PATCH" section for the full mechanics; `GET /otel/settings` in
Step 7 is a plain read, not queued). Capture `uuid` — every remaining
step's `workspace` field is this value.

## Step 2: Cert (for TLS on the receiver)

Full reference: the `evtura-cert` skill

```
POST /api/v1/secrets/certs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "otel-receiver-tls",
  "cert": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
  "key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----",
  "caCertChain": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"
}
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-e1a2-7b33-8f4c-2d3e4f5a6b7c", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

Capture `uuid` — Step 3 names it. `cert` and `key` are the receiver's
own certificate; `caCertChain` is the CA whose client certificates the
receiver will accept. They may as well be two separate Certs (one with
`cert`/`key`, one with only `caCertChain`). A Cert in another workspace
works too, once its `sharing` includes this workspace.

## Step 3: Otel receiver (mutual TLS, naming the cert)

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "otlp-receiver",
  "component": {
    "identifier": "otlp",
    "componentType": "receiver",
    "data": {
      "protocols": {
        "grpc": {
          "endpoint": "0.0.0.0:4317",
          "tls": {
            "evtura_cert": "018f4d2e-e1a2-7b33-8f4c-2d3e4f5a6b7c",
            "evtura_client_ca": "018f4d2e-e1a2-7b33-8f4c-2d3e4f5a6b7c"
          }
        }
      }
    }
  }
}
```

`evtura_cert` serves the cert's certificate and key; `evtura_client_ca`
requires client certificates issued by its CA chain (leave it out for
server-only TLS). File paths (`cert_file`, `key_file`, `ca_file`) are
rejected. The create is refused if the cert doesn't exist, is
disabled, isn't shared with this workspace, or lacks the part a key
uses.

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-f2b3-7c44-9a5d-3e4f5a6b7c8d", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

## Step 4: Otel exporter

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "otlp-exporter",
  "component": {
    "identifier": "otlp",
    "componentType": "exporter",
    "data": { "endpoint": "otel-collector.example.com:4317", "tls": { "insecure": true } }
  }
}
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-03c4-7d55-ab6e-4f5a6b7c8d9e", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

No real backend handy? Swap `identifier: "otlp"` for `identifier: "nop"`
with `"data": {}` — it accepts and discards everything, useful for
proving the pipeline wiring works before pointing it at something real.

## Step 5: Otel processor (optional)

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "batch-processor",
  "component": { "identifier": "batch", "componentType": "processor", "data": { "timeout": "5s", "send_batch_size": 1000 } }
}
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-14d5-7e66-bc7f-5a6b7c8d9e0f", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

## Step 6: Service pipeline (wires everything together)

This is where Steps 3-5 actually become a pipeline: `receivers`,
`processors`, and `exporters` are arrays of **config UUIDs**, not names
or identifiers. Nothing before this step does anything on its own.

```
POST /api/v1/otel/configs
{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "metrics-pipeline",
  "component": {
    "identifier": "metrics",
    "componentType": "servicePipeline",
    "receivers": ["018f4d2e-f2b3-7c44-9a5d-3e4f5a6b7c8d"],
    "processors": ["018f4d2e-14d5-7e66-bc7f-5a6b7c8d9e0f"],
    "exporters": ["018f4d2e-03c4-7d55-ab6e-4f5a6b7c8d9e"]
  }
}
```

```json
{ "code": 202, "message": "Create request has been queued for processing", "uuid": "018f4d2e-25e6-7f77-cd80-6b7c8d9e0f1a", "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99" }
```

`identifier: "metrics"` picks which telemetry signal this pipeline
carries. Evtura supports metrics pipelines only, so always use
`metrics`.

## Step 7: Verify it's actually live

1. `GET /api/v1/otel/configs/{uuid}` for **each** of the four component
   UUIDs (Steps 3-6) → check `publishStatus.activeOnAllMembers`. If
   `false`, `publishStatus.details[]` names which cluster member isn't
   active and `errorMessage` says why (e.g. a TLS setting from Step 3
   the OpenTelemetry module refused, or a receiver/exporter never referenced by a pipeline).
2. `referencedByOtelConfigs` on the receiver/processor/exporter (Steps
   3-5) should list the pipeline's UUID (Step 6) — confirms the wiring
   took effect, independent of whether it's *live* yet.
3. `GET /api/v1/otel/settings` → check `runtimeStatus.upOnAllMembers` to
   confirm the Evtura OpenTelemetry module itself is running on every
   cluster member (separate from any individual component's status).

Full field-by-field meaning of every status above, including why otel's
`publishStatus` shape differs from Envoy config's field of the same name:
[../reference/status.md](../reference/status.md).

## Doing the same thing over MCP

Every step above has the identical shape as an MCP `tools/call` — same
`workspace`/`operation`/`body` structure, just wrapped in JSON-RPC. Step
3 (the TLS receiver), for example:

```json
{
  "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": {
    "name": "otel_config",
    "arguments": {
      "operation": "create_config",
      "body": {
        "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
        "name": "otlp-receiver",
        "component": {
          "identifier": "otlp",
          "componentType": "receiver",
          "data": { "protocols": { "grpc": { "endpoint": "0.0.0.0:4317", "tls": { "evtura_cert": "018f4d2e-e1a2-7b33-8f4c-2d3e4f5a6b7c", "evtura_client_ca": "018f4d2e-e1a2-7b33-8f4c-2d3e4f5a6b7c" } } } }
        }
      }
    }
  }
}
```

The `cert` tool's `create` operation (Step 2) and `otel_config`'s
`create_config`/`get_settings` operations (Steps 3-7) follow the same
`operation`/`body` pattern as their REST requests above. See
[../reference/mcp-server.md](../reference/mcp-server.md) for connection
details and the `evtura-otel-config` skill
for the full operation list.
