# Attached configs (route attachment)

Several workspaces can serve routes and virtual hosts on one listener and
one domain. The workspace that owns the listener writes an ordinary
**direct** config (the parent). Every other workspace writes an
**attached** config that names the parent and adds route sets and virtual
hosts to it. Evtura merges them on every node the parent is published to.
The attaching workspaces need no access to the nodes.

## Contents
- What an attached config is
- What it may hold
- Attach points: what the parent offers
- What is checked when it commits
- How attached configs are merged
- HTTPS for attached virtual hosts
- The owner can't break an attachment
- When Envoy rejects a merged resource
- The parent's owner reviews every attachment
- Disabled attached configs
- Worked example

## What an attached config is

A config is `direct` (the default: `kind` left out or `"direct"`) or
`attached`. A direct config names its nodes in `publishTarget`. An
attached config has no `publishTarget`: it names a direct config as its
`parent` (by uuid; `kind` and `parent` are fixed after create) and is
published wherever the parent is. On each of the parent's nodes, Envoy is
served the parent with its attached configs merged in.

- A change that adds or removes the parent on a node moves its attached
  configs with it, in one snapshot: a node never serves the parent without
  its attachments, or attachments without their parent.
- An attached config's `publishStatus` has an entry for each of the
  parent's nodes: its own state there (its change in progress, whether the
  node serves its current version, and the state of the resources it is
  merged into), or why it is left out there.
- Its sharing is always `none`.

## What it may hold

- **Route sets** (`evtura.v1.RouteSet`, `data` `{name, parentVirtualHost,
  routes}`): routes for a top-level virtual host of the parent.
  `parentVirtualHost` is `<route configuration>/<name>`; each route is an
  `envoy.config.route.v3.Route`; `name` is unique within the config. One
  route set per virtual host per config. The virtual host must use
  `routes`, not `matcher`.
- **Virtual hosts** (`envoy.config.route.v3.VirtualHost`) for a top-level
  route configuration of the parent, named `<route configuration>/<name>`.
  Each domain is one of Envoy's forms: an exact name, a leading or
  trailing wildcard, or `*`. When the route configuration has `vhds`, the
  on-demand naming rule applies (see the SKILL.md's "Names, listener
  addresses and virtual hosts").
- **Its own HTTPS** for its virtual hosts (`evtura.v1.VirtualHostTls`,
  below).
- **Clusters, cluster load assignments, secrets and cert references**, for
  its own routes and TLS. Only the config itself may use them, and each
  must be used by something in it.

It can't hold listeners, route configurations, scoped route configurations
or runtimes, and it must attach something. Its routes:

- may not set `metadata`;
- must name their clusters (no `cluster_header` or cluster specifier
  plugins);
- may not disable a filter;
- may configure (`typed_per_filter_config`) only the HTTP filters the
  attach point lists.

## Attach points: what the parent offers

The parent's top-level virtual hosts are attach points for route sets, and
its top-level route configurations are attach points for virtual hosts.
Inline virtual hosts (inside a `RouteConfiguration`'s `virtual_hosts`)
and route configurations written inline in a listener can't be attached
to.

An attach point lists the HTTP filters attached routes may configure, in
its own metadata:

```json
"metadata": { "filter_metadata": { "evtura": {
  "configurableHttpFilters": ["envoy.filters.http.fault", "rl_public"] } } }
```

Each entry is the `name` of an `http_filters` entry in the connection
manager routing to the attach point: on a virtual host for route sets, on
a route configuration for attached virtual hosts. Evtura removes
`filter_metadata.evtura` from what Envoy receives.

## What is checked when it commits

- The parent exists, is a direct config that is neither deleted nor
  disabled, and is shared with the attaching workspace (its `sharing`
  includes that workspace).
- Every attach target is in the parent.
- Every reference resolves on every node of the parent, to the config's
  own resources or to a direct config shared with it.
- Its names are free on every node of the parent.
- When the parent's workspace differs, none of the parent's nodes may
  preserve stat prefixes (`preserveConfigStatPrefixes`).
- A domain is claimed once per route configuration, across the owner and
  every attached config.

## How attached configs are merged

- **Route sets** join the routes of the virtual host they attach to. Once
  a virtual host has a route set attached, all its routes, the owner's
  included, are sorted; the first match wins:
  1. the kind of path match: an exact `path`, then a `prefix` or
     `path_separated_prefix` (longer first), then a URI template (longer
     literal start first), then `safe_regex`, then a catch-all prefix
     (`""` or `/`), so the owner's `/` never hides a regex route;
  2. a `:method` header match first;
  3. more header matchers first;
  4. more query parameter matchers first;
  5. the older attachment first (the owner's routes count from the
     parent's creation, an attached config's from its creation, kept
     across updates), so a newcomer can't take an existing route's traffic
     by copying its match;
  6. workspace name, then config name;
  7. the order written.

  The sort applies within one route set too: don't rely on list order
  except between routes the keys above can't tell apart. A virtual host
  with no route set attached keeps its routes as written.
- **Attached virtual hosts** join the parent's route configuration like
  the parent's own top-level virtual hosts.
- **Overlapping paths are allowed.** Nothing stops one team's route from
  matching paths another's uses; the order above decides which answers.
- **Warnings** appear in the node's snapshot (`envoy_node` `get_snapshot`,
  and in the queued snapshot the node's validation workflows see): an
  attached route that an earlier route of another config with the same
  match hides completely (on the attached config's `attachment`), and the
  owner's routes running in a different order than written because route
  sets are attached (on the parent's `warnings`). The parent's entry also
  carries `merged`: its route configurations as Envoy receives them, each
  virtual host and route tagged with the config it came from, and its
  listeners that carry chains generated for attached virtual hosts with
  their own HTTPS. See the `evtura-envoy-snapshot` skill.

## HTTPS for attached virtual hosts

An attached virtual host is served over the parent's HTTPS by default,
with the parent's certificate. To serve it with its own certificate, the
attached config adds an `evtura.v1.VirtualHostTls`:

```json
{ "type": "evtura.v1.VirtualHostTls", "data": {
  "virtualHost": "rc-www/sales-vh",
  "downstreamTlsContext": {
    "common_tls_context": {
      "tls_certificate_sds_secret_configs": [ { "name": "sales-cert" } ],
      "tls_params": { "tls_minimum_protocol_version": "TLSv1_3" } } } } }
```

- `virtualHost` is one of the config's own top-level virtual hosts, given
  its own TLS once. Each of its domains is an exact name or starts with
  `*.`; a trailing wildcard or `*` can't be selected by SNI.
- `downstreamTlsContext` is Envoy's `DownstreamTlsContext`, limited to:
  `require_client_certificate`, `require_sni`, `session_timeout`,
  `disable_stateless_session_resumption`,
  `full_scan_certs_on_sni_mismatch`, `prefer_client_ciphers`, and in
  `common_tls_context`: `tls_params` (protocol versions, `cipher_suites`,
  `ecdh_curves`, `signature_algorithms`, `compliance_policies`),
  `tls_certificate_sds_secret_configs`, `alpn_protocols`,
  `validation_context_sds_secret_config`, and
  `combined_validation_context` (its
  `validation_context_sds_secret_config`, and in
  `default_validation_context` the subject-alt-name, SPKI, hash, depth,
  SCT, CRL, expiry, trust-chain and CA-list settings). Any other field is
  refused, naming it: inline keys, `key_log`, session ticket keys and
  `sds_config` among them.
- Certificates and the client CA are named only by `name`: each is an
  `evtura.v1.Secret.Cert` of the same config, `tlsCertificate` usage for
  certificates and `validationContext` for the client CA. At least one
  certificate is required.

**Where it is served.** Each of the parent's HTTPS filter chains that has
no `server_names` and routes to the virtual host's route configuration
over RDS is a *template*. In each template's listener, Envoy receives a
chain copied from it, selected by the virtual host's domains as
`server_names`, terminating with the attached config's TLS, and routing to
a route configuration Evtura generates for the virtual host. Clients that
send another or no server name stay on the parent's chains.

**Hosts on the wrong connection answer `421`.** Through the parent's
chains the virtual host's domains answer `421 Misdirected Request`, and
through its own chain every other host does, so a request is served only
under the certificate made for it. Browsers retry a `421` on a new
connection. When another listener of the parent (plain HTTP on port 80,
say) routes to the same route configuration, the domain answers `421`
there too: it becomes HTTPS-only.

**Checked at the attached config's commit** (refused with 400 unless
noted):
- the route configuration has a template in the parent;
- every template's listener has the `tls_inspector` listener filter and
  doesn't use `filter_chain_matcher`;
- the minimum TLS version is not below a template's (unset is TLS 1.2);
- each certificate covers each of the virtual host's domains (a `*.`
  domain needs the same wildcard name in the certificate);
- no certificate covers a domain another config's virtual host claims on
  the route configuration, and no domain of the config is covered by
  another attached config's own certificate there (so the parent's
  certificate must not name the attached domain);
- no chain of the template's listener with the same match already selects
  one of its domains (409).

**The owner's protections.** While an attached virtual host has its own
TLS, an update of the parent is refused, naming the attached config, if it
would remove the last template, remove `tls_inspector`, add
`filter_chain_matcher`, raise a template's minimum TLS version above the
attached one, select one of its domains in a chain of its own, or while an
attached certificate no longer covers its virtual host's domains (its team
renews it first). When the owner adds a domain that an attached
certificate covers, the change goes through and both configs' snapshot
entries carry a warning.

The attached config's `targets`, as the parent's validation workflows see
them, carry its `tls`: the server names and its certificate's name,
subject alt names, issuer and expiry. The private key is never shown.

## The owner can't break an attachment

While attached configs depend on it, an update or admin change of the
parent is refused, naming them, if it would:

- delete or disable the parent;
- narrow its sharing past an attached workspace;
- remove or rename an attach point, or move it inline;
- stop listing a filter an attached route configures;
- add `vhds` where an attached virtual host breaks the on-demand naming
  rule;
- add a node that preserves stat prefixes under an attached config of
  another workspace.

When the parent adds a node where an attached config's name is taken, or a
reference doesn't resolve, the attached config is left out on that node
(`attachment.status: "conflicting"` in the node's snapshot), and its
publish status says why. It comes back by itself, in the same snapshot,
as soon as a change frees the name or adds the missing resource on that
node.

## When Envoy rejects a merged resource

Envoy checks more than Evtura when it applies a resource, so a route
configuration with attached routes can still be rejected on a node; Envoy
then keeps serving the copy it last accepted.

- When the rejected copy came from an attached config's change, that
  config's publish status shows the resource in `error` and the parent's
  shows it `blocked`; other attached configs keep their deployed state.
- While it is rejected on a node, only the config whose change was
  rejected may change it there (a fix, a delete or a disable). Another
  config's change that would send that resource a new copy is refused
  (400, naming the blocking config); changes that leave the resource
  alone go through.
- It lifts when Envoy accepts a later copy. To unblock the owner at once,
  an admin of the attached config's workspace can disable that config.

## The parent's owner reviews every attachment

Besides the attaching workspace's own validation workflows, a create or
update of an attached config, and an admin change that enables one, runs
the parent's workspace's workflows for `attach_create_queued`,
`attach_update_queued` and `attach_admin_update_queued` (after the
attaching workspace's own), and passes only if every run approves.

- Those runs belong to the parent's workspace and use its AI provider;
  the attaching team sees only the verdict and its reason.
- `GetQueuedResource` gives them the proposed attached config in full
  (`requestBody`), plus `parent`: the parent as stored, the change's
  targets, every other attachment, and the merged route configurations
  and listeners with the change applied, each route tagged with its
  config. They can approve or reject, never patch another team's config
  (`PatchQueuedResource` is refused in these runs).
- Deleting, disabling, locking or unlocking an attached config runs none
  of the parent's workflows.
- The owner's own update of a parent with attachments also sees
  `attached` and `merged`, so one workflow covers both its own edits and
  everyone attaching to it.
- A definition that matches both the attaching workspace's own operation
  and the parent's `attach_` one (a global definition, or one in a
  workspace attaching to its own config) runs once, as the `attach_`
  operation, so it sees the parent and the merged result.
- Two teams attaching at the same time are each checked without the
  other; the node owner's snapshot workflows see the combined result.

See the `evtura-validation-workflow` skill for definitions.

## Disabled attached configs

A disabled attached config holds nothing: the parent can be changed, or
deleted, regardless of it. Enabling it checks it against the parent again,
and is refused if the parent no longer exists or no longer accepts it; it
can still be deleted.

## Worked example

Web owns `www.example.com`. Its direct config `www-edge` has a listener
routing over RDS to `rc-www`, and a top-level virtual host `rc-www/www-vh`
that lets attached routes configure the fault filter. Its admin settings
share it with Sales' workspace (`sharing: {"type": "selectedWorkspaces",
"selected": ["<ws-web>", "<ws-sales>"]}`).

```json
{
  "workspace": "<ws-web>", "name": "www-edge",
  "publishTarget": { "targetType": "nodes", "nodes": ["<node-1>", "<node-2>"] },
  "resources": [
    { "type": "envoy.config.listener.v3.Listener", "data": {
      "name": "http-80",
      "address": { "socket_address": { "address": "0.0.0.0", "port_value": 80 } },
      "filter_chains": [ { "filters": [ { "name": "envoy.filters.network.http_connection_manager",
        "typed_config": {
          "@type": "type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager",
          "stat_prefix": "www", "codec_type": "AUTO",
          "rds": { "config_source": { "ads": {} }, "route_config_name": "rc-www" },
          "http_filters": [
            { "name": "envoy.filters.http.fault", "typed_config": { "@type": "type.googleapis.com/envoy.extensions.filters.http.fault.v3.HTTPFault" } },
            { "name": "envoy.filters.http.router", "typed_config": { "@type": "type.googleapis.com/envoy.extensions.filters.http.router.v3.Router" } } ] } } ] } ] } },
    { "type": "envoy.config.route.v3.RouteConfiguration", "data": { "name": "rc-www" } },
    { "type": "envoy.config.route.v3.VirtualHost", "data": {
      "name": "rc-www/www-vh", "domains": ["www.example.com"],
      "metadata": { "filter_metadata": { "evtura": { "configurableHttpFilters": ["envoy.filters.http.fault"] } } },
      "routes": [ { "match": { "prefix": "/" }, "route": { "cluster": "web-frontend" } } ] } }
  ]
}
```

(`web-frontend` is a cluster in another of Web's direct configs on the
same nodes.) Sales attaches `/sales` from its own workspace, with its own
cluster. There is no `publishTarget`:

```
POST /api/v1/envoy/configs

{
  "workspace": "<ws-sales>", "kind": "attached", "parent": "<cfg-www-edge>", "name": "sales",
  "resources": [
    { "type": "evtura.v1.RouteSet", "data": {
      "name": "sales-paths", "parentVirtualHost": "rc-www/www-vh",
      "routes": [
        { "match": { "path": "/sales/health" }, "direct_response": { "status": 200 } },
        { "match": { "path_separated_prefix": "/sales" },
          "route": { "cluster": "sales-api", "timeout": "5s",
                     "regex_rewrite": { "pattern": { "regex": "^/sales/" }, "substitution": "/" } } } ] } },
    { "type": "envoy.config.cluster.v3.Cluster", "data": {
      "name": "sales-api", "type": "STRICT_DNS", "connect_timeout": "1s",
      "load_assignment": { "cluster_name": "sales-api", "endpoints": [ { "lb_endpoints": [ { "endpoint": {
        "address": { "socket_address": { "address": "sales-api.example.internal", "port_value": 8080 } } } } ] } ] } } }
  ]
}
```

On each of `www-edge`'s nodes, `rc-www/www-vh` then holds, in this order:
`/sales/health` (exact path), `/sales` (prefix), and Web's `/` (catch-all,
always last). Poll the queue as for any config; then read the attached
config's `publishStatus` for one entry per node of the parent, or a
node's snapshot (`merged`) for the route order Envoy receives.
