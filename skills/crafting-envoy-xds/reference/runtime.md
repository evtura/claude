# Runtime

## Contents
- Required fields
- Minimal valid example
- Common validation errors
- Related resources

`envoy.service.runtime.v3.Runtime` is deliberately tiny — a named layer of
arbitrary key/value overrides that Envoy consults at runtime for feature
flags and tunables (e.g. `overload.global_downstream_max_connections`,
percentage-based fault-injection toggles). There's no schema for its
contents, so this file is short by design, not by omission.

## Required fields

| Field | Required by | Notes |
|---|---|---|
| `name` | PGV, min 1 rune | Self-describing resource name. |
| `layer` | Optional; a `google.protobuf.Struct` (arbitrary JSON object) | **Zero validation on its contents** — any keys/values are accepted, Evtura™ and Envoy's schema don't check them. |

## Minimal valid example

```json
{
  "name": "runtime-overrides",
  "layer": {
    "overload.global_downstream_max_connections": 50000,
    "envoy.reloadable_features.some_feature_flag": true
  }
}
```

## Common validation errors

- Empty `name` → PGV error, "value length must be at least 1 runes". This
  is the only way this resource type can fail validation — `layer` accepts
  any JSON object shape, so double-check key names and values by hand
  (or against Envoy's runtime key documentation) since nothing here will
  catch a typo.

## Related resources

- `.proto` reference: trimmed local copy at
  [../proto/runtime.proto](../proto/runtime.proto) (no network needed);
  untrimmed web version at
  [rtds.proto](https://www.envoyproxy.io/docs/envoy/v1.40.0/api-v3/service/runtime/v3/rtds.proto)
  — version-pinned, see
  [common-patterns.md](common-patterns.md#where-these-schemas-come-from-protobuf-reference).
