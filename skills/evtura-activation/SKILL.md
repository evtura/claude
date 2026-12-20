---
name: evtura-activation
description: Check and set an Evtura Deployment's activation via REST — read the activation state, submit an activation code, change the code on a running Deployment, or rename the Deployment. Use when every Evtura API call returns 503 "This Deployment isn't activated", when setting up a new Deployment, when a Deployment has stopped and needs a new activation code, or when the user asks how to activate Evtura or why its API and MCP server aren't responding. REST-only, admin user only.
---

# Evtura activation

This skill covers Deployment activation specifically. For what Evtura
is, REST auth conventions (base URL, `Authorization: Bearer <api-key>`
header) and the rest of the API, see the `evtura-overview` skill.

An Evtura **Deployment** (one installation — a single member or a
cluster) must be activated with an **activation code** created in the
Evtura portal before it does anything. Until then — and again if it
later stops — the activation routes below are the **only** routes it
serves:

- Every other REST path, and the MCP endpoint, answer
  `503` with `"This Deployment isn't activated, so it serves only
  /api/v1/activation."`
- Nothing else runs either: no Envoy servers listen, the Evtura OpenTelemetry
  module doesn't start, no queued change is processed.

So if a previously unknown Evtura returns `503` on everything, check
activation first — it isn't a cluster outage.

## Who can call it

**Only the built-in `admin` user's API key** — on an unactivated
Deployment and on a running one alike. No role or ACL grants access to
anyone else.

- Any other key, or no key, gets `401` on an unactivated Deployment
  (`"Only the admin user's API key can activate this Deployment…"`) and
  `403` on a running one.
- If the admin user has no API key yet, the operator sets the
  `ADMIN_BOOTSTRAP_API_KEY` environment variable to a new key and
  restarts the Deployment. That's an operator step on the host — ask
  the user to do it; never ask them to paste the key into chat if they
  can put it in their client config instead.

## REST API

Base path `/api/v1` (spec: `openapi/activation.yaml`, plus
`openapi/common.yaml`). These calls are **synchronous** — no queue, no
`202`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/activation` | Read the activation state |
| PUT | `/activation` | Submit an activation code, with the Deployment's name |
| PATCH | `/activation` | Change the code, the name, or both (JSON Merge Patch) |

Any other method answers `405`, with an `Allow` header listing these.

### Response shape

All three return an `ActivationResponse` (also on most errors — see the
table below):

| Field | Type | Notes |
|---|---|---|
| `code` | integer | The HTTP status of this response. |
| `message` | string | What happened and what to do next — relay it to the user. |
| `state` | `not_activated` \| `active` \| `stopped` | The Deployment's activation state **after** this request. |
| `reason` | string, optional | A stable value for scripts; absent when there's nothing to explain. See below. |
| `deploymentUuid` | string, optional | This Deployment's UUID. |
| `deploymentName` | string, optional | This Deployment's name, the same on every member. Absent when it has none. |

States:

- `not_activated` — never activated. Submit a code.
- `active` — activated and serving normally.
- `stopped` — was active, but has stopped serving (its `reason` and
  `message` say why). Submit a **new** code to start it again.

### Submitting a code

```
PUT /api/v1/activation
Authorization: Bearer <admin-api-key>
Content-Type: application/json

{ "activationCode": "<code from the Evtura portal>", "deploymentName": "prod-east" }
```

```json
{
  "code": 200,
  "message": "This Deployment is activated.",
  "state": "active",
  "deploymentUuid": "018f4d2e-7c3a-7c11-89d4-e3b2a1f0e5c6",
  "deploymentName": "prod-east"
}
```

`deploymentName` is optional. A PUT **replaces** the name: one without
`deploymentName` leaves the Deployment without a name, and the Evtura
portal then shows it under its activation code's name. To change the
code and keep the name, PATCH the code instead (below).

Each call with a new code makes **one** attempt with the Evtura portal
and answers with its result. The Deployment's activation, and its name,
change only if the portal accepts the code, so **retrying after a
failure is always safe**. On a running Deployment the same call changes
the activation code without a restart. Submitting the Deployment's
current code makes no attempt: with the same name it changes nothing,
with another name it renames the Deployment. After a first activation,
give the Deployment a moment to start its full API before making other
calls.

| Status | Meaning | Retry the same request? |
|---|---|---|
| `200` | The code was accepted, or is already this Deployment's code (and a new name, if given, was saved). | — |
| `400` | The request can't be used: the body isn't valid, the name isn't usable, the code is badly formatted, refused by the portal, or it's the code this Deployment stopped under. | No — fix the request, or use a different code. |
| `401` / `403` | Not the admin user's API key. (Plain `{code, message}` body.) | No — fix the key. |
| `405` | Not a method `/activation` has (only GET, PUT and PATCH). (Plain `{code, message}` body.) | No. |
| `413` | The body is over 4 KiB, while the Deployment isn't activated or has stopped. (Plain `{code, message}` body.) | No. |
| `415` | A PATCH whose `Content-Type` isn't `application/merge-patch+json`. | No — fix the header. |
| `429` | Rate limited. | Yes, after the `Retry-After` header's seconds (at most a day). |
| `451` | Evtura can't provide its services where this Deployment's requests come from. | No. |
| `500` | The portal accepted the code, or a new name was given, but it couldn't be stored. | Yes — submit it again. |
| `503` | The Evtura portal couldn't be reached. | Yes, later. The Deployment needs outbound network access to the portal. |

### `reason` values

Use `reason` to branch in a script; show `message` to a person.

| `reason` | Meaning |
|---|---|
| `code_format_invalid` | The submitted text isn't a well-formed activation code — check for truncation or stray whitespace. |
| `body_invalid` | The request body isn't one this route takes: not JSON, a field of the wrong type, a field it doesn't have, or (PATCH) no field at all. |
| `name_invalid` | `deploymentName` isn't usable: empty, longer than 128 UTF-16 code units, or holding a control character. |
| `credential_invalid` | The portal doesn't recognize the code. Reported only for a refusal the portal signed. |
| `credential_expired` | The code has expired or was deleted in the portal. Create a new one. Reported only for a refusal the portal signed. |
| `stopped_under_this_code` | The Deployment stopped under this very code; resubmitting it won't help. Use a new one. |
| `account_locked` | The Evtura account is locked. Resolve it in the portal. |
| `account_deactivated` | The Evtura account was deactivated. |
| `software_deprecated` | This Evtura version is no longer supported. Upgrade the Deployment. |
| `refusal_unverified` | The portal's refusal couldn't be verified, so the code may still be good. Try the same code again later. |
| `reply_unverified` | A reply came back that couldn't be verified, often because of a proxy on the path to the portal. Try again later. |
| `unexpected_reply` | A reply came back that wasn't expected, often from a proxy on the path to the portal. Try again later. |

Other values may appear; treat an unrecognized `reason` as "read
`message`".

### Naming the Deployment

The name is shown by the Evtura portal and in every answer here. Use a
label such as `staging-cluster`, never personal data. Set it with the
code (PUT or PATCH), or on its own with a PATCH:

```
PATCH /api/v1/activation
Authorization: Bearer <admin-api-key>
Content-Type: application/merge-patch+json

{ "deploymentName": "prod-east" }
```

- `"deploymentName": null` removes the name; the portal then shows the
  Deployment under its activation code's name. Leaving the field out of
  a PATCH keeps the name.
- The new name is saved at once, and every member reports it. On an
  **active** Deployment, the Evtura portal gets it with the Deployment's
  next check-in, which **can take up to a day**; the answer is `200` and
  its `message` says so. There's nothing to retry. A new code submitted
  with a name sends the name to the portal straight away.
- On a Deployment that isn't active, the name is saved and goes to the
  portal with the next activation.
- `activationCode` in a PATCH can't be `null`.

## Activation codes and the Portal

- The user creates a code on the Evtura Portal, under Activation Codes
  (https://evtura.ai/activation-codes, after signing in). A code is valid
  for 1 to 24 hours, chosen when it's created, and is **shown only
  once**. Each code activates one Deployment; an expired or used code
  needs a new one.
- The Portal's Deployments page (https://evtura.ai/deployments) shows
  each Deployment's status: **Active** (checked in within 30 hours),
  **Delayed** (last check-in 30 hours to 15 days ago), **Offline** (15
  days or more; it stops 30 days after its last check-in), **Error** (its
  latest check-in was refused: check its logs and clock) and **Stopped**
  (submit a new code).
- A deprecated beta version keeps running until its stop date, but
  can't be activated with a new code (`software_deprecated`): upgrade
  first.

## Typical flows

**New Deployment**: `GET /activation` → `state: "not_activated"` → the
user creates a code in the Evtura portal → `PUT /activation` (with a
`deploymentName` if they want one) → `200`
with `state: "active"` → continue with the `evtura-overview`
end-to-end examples.

**Everything suddenly returns 503**: `GET /activation`. If `state` is
`stopped`, report `message` and `reason` to the user — the fix is
usually a new activation code (or an upgrade, for
`software_deprecated`). If the `GET` itself fails to connect, it's a
network or host problem instead, not activation.

**Rotating the code on a running Deployment**: `PATCH /activation` with
`{"activationCode": "<new code>"}`, which keeps the name (a PUT would
replace it). A failure leaves the current activation untouched.

**Renaming**: `PATCH /activation` with `{"deploymentName": "<name>"}`.
No activation code is needed.

## If a dev MCP server is connected

There is no MCP tool for activation, and the MCP endpoint itself is
unavailable until the Deployment is activated — REST is the only way.
A dev MCP server that fails to connect with a `503` is a strong hint
that activation is what's missing.

## Docs

When it helps, give the user the matching link; when you need detail
this skill doesn't have, fetch the page (WebFetch, or a web-fetch agent).

- https://evtura.ai/docs/getting-started/deployments — what a Deployment
  is, `#creating-an-activation-code`, `#activating-a-deployment`,
  `#deployment-status` and `#versions`.
- https://evtura.ai/docs/getting-started/install-evtura — installing
  Evtura.
- https://evtura.ai/docs/getting-started/demo/set-up — the demo, which
  activates itself from `ACTIVATION_CODE`.
- https://evtura.ai/docs/availability — beta status.
