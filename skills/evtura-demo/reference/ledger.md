# The ledger

`~/.evtura/claude/plugin/demo/ledger.json`, outside both repos. It records
every change a feature makes, so the feature can put it back and "where am I" can
find anything left behind. Create the folder if it's missing. Claude reads
and writes it itself; it isn't a step the user runs.

```json
{
  "deployment": "https://localhost:10440",
  "progress": { "feature": "rollback", "step": 5 },
  "changes": [
    {
      "id": "rollback-1",
      "feature": "rollback",
      "createdAt": "2026-11-27T10:12:00Z",
      "objects": [],
      "patches": [
        { "kind": "envoy_config", "uuid": "…", "name": "sales", "as": "sam", "before": "~/.evtura/claude/plugin/demo/sales-before.json" },
        { "kind": "envoy_node_admin", "uuid": "…", "name": "envoy-infra-0", "as": "izzy", "before": { "snapshot": null } }
      ],
      "cluster": []
    }
  ]
}
```

- **Record each change as soon as it's accepted**, before it's live, so the
  put-back finds changes that never went live.
- **Record who made it** (`as`, the curl config's name). Its put-back runs
  as the same user. Use Amber only as a fallback, and only if the user
  agrees.
- **A patch to a seeded object records what it replaced** (`before`, inline
  or a saved file), so the put-back restores exactly that. The same for
  cluster changes (`cluster`: the `kubectl` or `make` target, and the value
  before).
- **Objects a feature creates** (`objects`) get names prefixed `try-`. The
  ledger, not the name, is what cleanup trusts.
- **"Remove what I added"** undoes changes newest first, and within one
  change in reverse order: attachments before their parents, a fix before
  an unpin.
- **Put-backs are free with the AI workflows on**, except updates: deletes
  aren't matched, but putting a patched config back is billed like the
  change was.
- **A ledger for another deployment** (`deployment` differs) is reported and
  set aside, never acted on.
- After `make demo/reset`, the seeded workspaces are gone, with everything a
  feature added inside them. "Where am I" notices and clears those entries.
