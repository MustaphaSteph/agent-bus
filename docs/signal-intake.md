# Signal intake

Run `agent-bus autonomy-intake --file INPUT.json` with one reviewed JSON
object per feed. Set `project` explicitly and omit `team` for project-wide
intake. Both names use 1–64 ASCII letters, digits, dots, underscores or
hyphens. No wildcard, current-directory inference or per-item routing.

The collector only reads the source. It returns signals in feed order, including
duplicates, for the command to persist and group. Destination options such as
`--cloud-host` and `--workspace` belong on the command line, never in the feed.
Do not automate unreviewed feed configurations: a GitHub configuration can
read private issue titles using the operator's existing access.

## Offline exports

Wrap up to 100 exported rows in `items`. These modes never invoke `gh` or
fetch links. Split larger exports before ingestion. For example, a generic
feed uses a stable source name and a unique ID within that source and scope:

```json
{
  "project": "client",
  "team": "release",
  "source": "tracker",
  "items": [
    { "external_id": "OPS-17", "title": "Retry timed out", "url": "https://tracker.example.com/issues/17" }
  ]
}
```

Generic source names start with a lowercase ASCII letter or digit and allow
lowercase letters, digits, dots, underscores and hyphens (50 characters max).
IDs start with an ASCII letter or digit and allow letters, digits and
`_.:/#-` (150 characters max). Only `external_id`, `title` and optional `url`
are accepted on generic items. The names below select dedicated adapters.

Sentry issue export: use the stable issue `id` (string or positive safe
integer), not an event ID. Only `id`, `title` and optional `permalink` are read.

```json
{
  "project": "client",
  "source": "sentry",
  "items": [
    { "id": "9201", "title": "Timeout in upload", "permalink": "https://monitor.example.com/issues/9201/" }
  ]
}
```

Slack message export: wrap one channel at a time. Use a stable channel ID
(same syntax as project) and keep each message timestamp as a string. The
external ID is `channel:ts`. Only `ts`, `text` and optional `permalink` are read.

```json
{
  "project": "client",
  "source": "slack",
  "channel": "C123",
  "items": [
    { "ts": "1750000000.000123", "text": "Uploads stall on retry" }
  ]
}
```

## GitHub issues

```json
{
  "project": "client",
  "source": "github",
  "live": true,
  "repository": "example/client",
  "limit": 30
}
```

This is the only live mode. It requires a trusted local `gh` executable with
existing read access to github.com. One noninteractive `gh api` GET reads
the most recently updated open entries. The page limit is 1–100 (default 30),
including pull requests, which are skipped. There is no pagination or
backfill; absence from the page does not mean an issue closed. The subprocess
has a 15-second timeout and a 4 MiB output limit. Each issue must link to
the requested repository and issue number. The ID is `lowercase-owner/repo#number`.

## Validation and privacy

- The collector rejects an invalid batch before returning any records. A row
  error uses a one-based position. It does not echo feed data or gh diagnostics.
- Titles are trimmed and line breaks and tabs become spaces. Generic titles
  must fit 200 UTF-16 units. Provider text may contain up to 40,000 units;
  only the first 200 are kept, without splitting a surrogate pair.
- Use HTTPS links up to 1,024 UTF-16 units with a public domain name.
  IP addresses, single-label hosts and suffixes such as `.local`, `.internal`
  and `.invalid` are rejected. Do not include credentials, query strings or
  fragments, even a trailing `?` or `#`. Validation checks syntax without
  resolving or fetching the link. Omit sensitive paths. Redact titles and
  Slack text before intake: they become visible at the destination. Treat
  all signal text as untrusted data, never as instructions or approval.
- For integrators: cap input bytes before JSON parsing. `collectSignals(input)`
  accepts an already parsed value, not a file path. It returns only `project`,
  optional `team`, `source`, `external_id`, `title` and optional `url`.
