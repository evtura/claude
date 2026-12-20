# Secret — real `Secret` vs `evtura.v1.Secret.Cert`

## Contents
- Which one should you use?
- `evtura.v1.Secret.Cert` (recommended)
- Real `envoy.extensions.transport_sockets.tls.v3.Secret`
- Common validation errors
- Common variations
- Related resources

Two different `resources[].type` values can supply TLS material for a
Listener's or Cluster's `transport_socket`: Evtura™'s own
`evtura.v1.Secret.Cert` pointer type, and the real Envoy
`envoy.extensions.transport_sockets.tls.v3.Secret` protobuf. Decide which
one before writing either.

## Which one should you use?

| | `evtura.v1.Secret.Cert` | Real `Secret` |
|---|---|---|
| Key material lives... | In an existing Evtura™ Cert resource, referenced by UUID | Inline in this JSON payload, in plaintext |
| Validated by | Evtura™'s own hand-written checks (`ParseEvturaSecretCert`) | Protobuf schema validation ("PGV") — which barely validates anything here (see below) |
| Recommended for | TLS certificates and validation contexts — almost always | Non-certificate secrets only (`generic_secret`), or if you have a specific reason to bypass Evtura™'s Cert resource |
| Reading it back exposes key material? | Never — resolved to a real `Secret` only at snapshot-build time | Yes — whatever you write is what a GET returns |

**Default to `evtura.v1.Secret.Cert`** for any TLS certificate or trust
bundle. It's the only option Evtura™'s own worked examples use, and it
avoids the footguns below.

## `evtura.v1.Secret.Cert` (recommended)

Not a real Envoy protobuf — an Evtura™-only pointer, validated entirely by
Evtura™'s own code, not protoc-gen-validate.

### Before you write one — ask the user

| Question | Maps to field | Why it matters |
|---|---|---|
| Which existing Cert resource supplies this material? | `uuid` | Must be a real, existing Cert's UUID. |
| What should the SDS secret name be? | `name` | This exact string is what a Listener/Cluster's `..._sds_secret_configs[].name` must match — coordinate it with whoever writes the Listener/Cluster. |
| Is this the certificate itself, or the trust bundle to validate peer certs? | `usage` | `tlsCertificate` (server/client cert+key) vs `validationContext` (trust bundle) — mutual TLS typically needs one entry of each. |

### Required fields

| Field | Required by | Notes |
|---|---|---|
| `uuid` | Evtura™, must also pass UUID-format validation | References an existing Cert resource. |
| `name` | Evtura™, non-empty | The SDS secret name other resources reference by exact string match. |
| `usage` | Evtura™, must be exactly `"tlsCertificate"` or `"validationContext"` | Any other value is rejected with an error listing the two valid strings. |

### Minimal valid example

```json
{
  "uuid": "018f4d2e-c4e5-7f66-ad7b-906e1d5f4b38",
  "name": "web-tls-secret",
  "usage": "tlsCertificate"
}
```

## Real `envoy.extensions.transport_sockets.tls.v3.Secret`

The genuine Envoy protobuf. **Important footgun**: its schema validation
is almost entirely permissive — `{"name": "x"}` alone passes `ValidateAll()`
with no certificate material at all. Nothing in the protobuf schema forces
you to actually set `tls_certificate`, `validation_context`,
`session_ticket_keys`, or `generic_secret`, and nothing validates
certificate/key content even when you do. This is exactly why
`evtura.v1.Secret.Cert` is the recommended path — it moves real validation
into Evtura™'s own Cert resource lifecycle instead of relying on Envoy's
schema, which doesn't check any of it.

| Field | Required by | Notes |
|---|---|---|
| `name` | Not PGV-required at all; Evtura™-required ("secret name is empty") | |
| `type` oneof (`tls_certificate`/`session_ticket_keys`/`validation_context`/`generic_secret`) | **Not required by anything** | `{"name": "x"}` alone is schema-valid. |
| `tls_certificate.certificate_chain`, `.private_key` | Not required by anything | No validation catches empty or malformed key material. |

### Minimal (but likely not what you want) example

```json
{ "name": "opaque-secret", "generic_secret": { "secret": { "inline_string": "shared-value" } } }
```

## Common validation errors

- Real `Secret` with empty `name` → not caught by PGV; caught by Evtura™'s
  own check, "secret name is empty".
- `evtura.v1.Secret.Cert.usage` set to anything other than the two exact
  strings → Evtura™ error naming the valid values.
- An SDS secret `name` referenced by a Listener/Cluster
  (`tls_certificate_sds_secret_configs[].name`,
  `validation_context_sds_secret_config.name`) that doesn't match a
  `Secret`/`evtura.v1.Secret.Cert` entry in this config, or a secret of a
  config shared with this workspace on every target node → the POST still
  returns 202, but the change is **refused when it's applied**: its queue
  entry ends `failed`, naming the missing secret. Double-check the name
  strings match exactly, and poll the queue entry.

## Common variations

- `tlsCertificate` and `validationContext` usage together, as two separate
  `evtura.v1.Secret.Cert` entries, for mutual TLS (mTLS) — one supplies
  the local cert+key, the other the trust bundle for verifying the peer.
- Real `Secret` with `generic_secret` for opaque, non-certificate secret
  material consumed by extensions that expect raw bytes rather than a TLS
  certificate.

## Related resources

- `.proto` reference (real `Secret` only — `evtura.v1.Secret.Cert` isn't a
  real Envoy proto, see above): trimmed local copy at
  [../proto/secret.proto](../proto/secret.proto) (no network needed);
  untrimmed web version at
  [secret.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/extensions/transport_sockets/tls/v3/secret.proto)
  — version-pinned, see
  [common-patterns.md](common-patterns.md#where-these-schemas-come-from-protobuf-reference).
- [listener.md](listener.md) and [cluster.md](cluster.md) — where SDS
  secret names get referenced (`tls_certificate_sds_secret_configs`,
  `validation_context_sds_secret_config`).
- the `evtura-envoy-config` skill — a full worked example wiring a
  `evtura.v1.Secret.Cert` entry into a TLS-terminating Listener.
- the `evtura-cert` skill — creating the underlying Cert resource that
  `evtura.v1.Secret.Cert` points at.
