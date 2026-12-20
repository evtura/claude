---
name: evtura-cert
description: Create, read, update, delete, and manage TLS certificate material (cert/key/CA chain) for Evtura Certs via REST, and how Envoy and Otel configs reference them (evtura.v1.Secret.Cert, the otel tls keys evtura_cert / evtura_ca / evtura_client_ca) and pick up a rotated cert. Use when the user wants to create/list/update/delete an Evtura cert, reference or rotate a cert used by an Envoy config or Otel config, or asks about cert fields or sync status.
---

# Evtura cert

This skill covers the `cert` resource specifically. For what Evtura is,
the full resource dependency graph, RBAC roles, REST auth conventions
(base URL, `Authorization: Bearer <api-key>` header, how to craft a
request/response from the spec), and versioning/status conventions, see
the `evtura-overview` skill. For the async queue + `PATCH` pattern used
by the endpoints below, see `evtura-overview/reference/rest-api.md`'s
"Async queue & PATCH" section.

A Cert holds TLS material (certificate, private key, and/or CA chain) for
use by other Evtura resources. It's the most-referenced resource type
after Workspace — Envoy servers, Envoy nodes, Envoy configs, and Otel
configs can all reference a Cert.

## Fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `workspace` | string (UUID) | Yes | Immutable after creation. |
| `cert` | string (PEM, 1-6000 chars) | No | CERTIFICATE blocks only: the certificate `key` belongs to, then any intermediates. Must be given together with `key` (enforced by validation, not the schema's `required` list). Returned in full on read; left out of a CA-only cert's read. |
| `key` | string (PEM, 1-6000 chars) | No | Must be given together with `cert`. **Write-only** — redacted to the literal string `*****` on read. Left out of a CA-only cert's read, like `cert`, so a read can be sent back as a PUT. |
| `caCertChain` | string (PEM, 1-25000 chars) | No | One or more concatenated CA certificates; a non-CA certificate is refused. Returned in full on read. |
| `name` / `description` | string | No | For identification. |

A cert can hold a leaf cert+key pair, a CA chain, or both, depending on
what it's used for (leaf material for `tlsCertificate` usage, a chain for
`validationContext` usage — see how Envoy configs reference certs in the
`evtura-envoy-config` skill).

`cert` holds PEM CERTIFICATE blocks only: the certificate `key` belongs to,
optionally followed by its intermediates. A private key or any other PEM
block or text in `cert` is refused. `caCertChain` holds CA certificates
only: a certificate whose basic constraints say it isn't a CA is refused,
and when `cert` is given the chain must have signed it. Validity dates are
never a reason to refuse a cert: an expired or not-yet-valid certificate
is accepted, with or without a chain, so a renewal can be uploaded ahead
of time; `certMeta` shows its dates.

## Dependency graph

- **References:** Workspace.
- **Referenced by:** Envoy servers, Envoy configs, Envoy nodes (admin
  proxy), Otel configs. Disabled ones, insecure Envoy servers, and nodes
  whose admin proxy is off or insecure hold no reference.

Deleting a cert is refused while any of them uses it, and so are
disabling it and narrowing its sharing so that a user would be cut off.
A cert's read carries `referencedByEnvoyConfigs`; its
`referencedByEnvoyServers` and `referencedByOtelConfigs` are always empty,
whatever uses it, so don't rely on them.

An Envoy config references a cert via an `evtura.v1.Secret.Cert` resource
entry (`{uuid, name, usage}`) — resolved into real Envoy TLS secret
material only when building the target node's snapshot, never exposed
through the Cert or Envoy config APIs directly. An Otel config names a
cert by UUID inside a component's `tls` block (below).

## Using a cert in an otel config

An otel component's `tls` block names certs by UUID:

| Key | The cert must have | Effect |
|---|---|---|
| `evtura_cert` | certificate and key | served (receiver) or presented as a client certificate (exporter) |
| `evtura_ca` | CA chain | verifies the other side (as `ca_pem`) |
| `evtura_client_ca` | CA chain | requires client certificates issued by the chain (`otlp` receiver only) |

The cert must exist, be enabled, and be shared with the otel config's
workspace. Every otel snapshot carries the material of the certs it uses,
as of when it was built; nothing is written to disk, and file paths
(`cert_file`, `key_file`, `ca_file`, `client_ca_file`) are rejected. See
the `evtura-otel-config` skill for where each key goes.

## Rotating a cert

When a cert's certificate, key or CA chain changes, every Envoy config and
Otel config that uses it is rebuilt with the new material (an internal
update whose trigger detail names the cert), so nodes and the OpenTelemetry module
pick it up without anyone editing those configs. A pinned otel snapshot
keeps the material it was built with until a newer one is pinned or the
mode goes back to `latest`.

The change also reaches, without a new version of them, running Envoy
servers that use the cert (their listeners restart with the new material,
and connected proxies reconnect) and the admin proxy of every Envoy node
that uses it (once a cluster member has applied the change, the requests it
proxies use the new certificate and CA chain). An update that leaves the
certificate, key and CA chain unchanged, such as a rename or an admin
change, reaches none of them.

A cert update is refused when an enabled otel config, envoy config, envoy
server or envoy node (its admin proxy) uses a part (the certificate and
key, or the CA chain) that the new version no longer has; the message names
each of them and what it uses the cert as. Disabled ones, insecure envoy
servers and nodes whose admin proxy is off or insecure don't count.

## REST API

Base path `/api/v1/secrets` (spec: `openapi/cert.yaml`, plus
`openapi/common.yaml` for shared schemas/params).

| Method | Path | Purpose |
|---|---|---|
| GET | `/certs` | List |
| POST | `/certs` | Create |
| GET | `/certs/{uuid}` | Get |
| PUT | `/certs/{uuid}` | Update |
| PATCH | `/certs/{uuid}` | RFC 7396 merge-patch |
| DELETE | `/certs/{uuid}` | Delete |
| GET | `/certs/{uuid}/queue` | List queue entries |
| GET | `/certs/{uuid}/queue/{queueUuid}` | Get queue entry status |
| GET | `/certs/{uuid}/admin` | Get admin settings |
| PUT | `/certs/{uuid}/admin` | Update admin settings |
| PATCH | `/certs/{uuid}/admin` | Merge-patch admin settings |

A `PUT` replaces the whole cert, so it must carry `cert`, `key` and
`caCertChain` again (Evtura can't read the stored key back). To rename
or change the description, `PATCH` only those fields.

Every request body may hold only the fields its schema lists; any other field is
refused with 400. That includes `workspace` in a PUT or PATCH (a resource's
workspace never changes) and read-only fields copied from a GET response, such
as `uuid`, `versionId` or `disabled` (admin settings change through `/admin`).
Build an update body from the fields you mean to set, not from a GET response.

### Worked example

```
POST /api/v1/secrets/certs
Authorization: Bearer <api-key>

{
  "workspace": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "name": "web-tls-cert",
  "cert": "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----",
  "key": "-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
}
```

```json
{
  "code": 202,
  "message": "Create request has been queued for processing",
  "uuid": "018f4d2e-c4e5-7f66-ad7b-906e1d5f4b38",
  "queueUuid": "018f4d2e-c1a2-7e55-9c6a-8f6d0c4e3a99"
}
```

Poll `GET /certs/{uuid}/queue/{queueUuid}` until `status: "done"`, then
`GET` the cert. Key material is sensitive — avoid asking a user to paste a private key
directly into chat if there's another way to get it into Evtura.

## If a dev MCP server is connected

If Evtura's dev MCP server is connected (see the
`evtura-mcp-server` skill), the `cert` tool does the
same thing as the REST endpoints above — operations `create`, `get`,
`list`, `update`, `patch`, `delete`, `get_admin`, `update_admin`,
`patch_admin`, `list_queue`, `get_queue`. Call `tools/list`
to confirm it's actually available before assuming so; REST is the only
path guaranteed to work everywhere.

## Reading certs in a validation workflow

A validation workflow stage reads certs with the Evtura resource tools
(listed on the stage, with `cert` among the types it may read):

| Tool | Arguments | Returns |
|---|---|---|
| `GetResources` | `{"type": "cert", "uuids": ["<cert uuid>"]}` | The cert: `name`, `description`, `workspace`, `cert`, `caCertChain`, `certMeta` (serial number and validity dates) and `versionId`. `key` is `"[redacted]"` alongside a `cert`; a cert holding only a CA chain has no `cert` or `key`. |
| `GetResources` | `{"type": "cert", "uuids": ["<cert uuid>"], "versionIdType": "specified", "versionId": <N>}` | Version N of the cert. |
| `ListResources` | `{"type": "cert"}` | Certs, without their PEM material. |
| `GetResourceAdmins` | `{"type": "cert", "uuids": ["<cert uuid>"]}` | The cert's admin settings (`locked`, `disabled`, `sharing`). |

- A workspace workflow reads only its own workspace's certs; a global
  workflow reads every workspace's. A cert outside that scope, or a
  version that is not the cert's, comes back as `{"uuid": ...,
  "error": "not found"}`.
- To check the certificates an Envoy node is sent for configs of other
  workspaces, read the node's snapshot instead: each cert reference
  there carries `certInfo` - subject, issuer, DNS names, validity dates
  and more - without the cert itself (see the `evtura-envoy-snapshot`
  skill).
- Cert changes themselves are not validated by workflows yet.

## Admin settings

`locked`, `disabled`, `sharing` — the same as every other resource.
`sharing` is what lets an Envoy or Otel config in another workspace use
the cert. A workspace you share a cert with its private key can serve
that key on any node it publishes to: don't share certs that hold a key;
to let others verify a certificate, share one that holds only the CA
chain. `locked` and `disabled` default to `false`, and a `PUT .../admin`
that leaves one out sets it to `false`: use `PATCH` to change one
setting. There is no `copyToDisk` any more, and `get_admin` returns no
disk paths.

## Status fields

Cert is the one resource using `syncStatus` instead of the common
`clusterSyncStatus` shape. Queue `status` (on `GET .../queue[/...]`) is
the 8-value variant, including `waiting`: the change is committed and
waits for the cluster to confirm it, or to queue the updates of the
configs that use the cert. It resumes by itself, and `statusMessage` says
what it waits for. Certificate changes aren't held by validation
workflows.

## Docs

When it helps, give the user the matching link; when you need detail
this skill doesn't have, fetch the page (WebFetch, or a web-fetch agent).

- https://evtura.ai/docs/reference/certs — fields, relationships,
  `#rotating-a-cert`, `#admin-settings` and `#status`.
- https://evtura.ai/docs/limitations/multi-tenancy-limits#certificates-with-a-private-key
  — why not to share certs with keys.
- https://evtura.ai/docs/reference/conventions#protected-dependencies —
  why a cert in use can't be deleted or disabled.
