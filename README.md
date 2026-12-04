# Redirect Manager (Sitecore Marketplace App)



Manage pathname redirects stored in **Vercel Global Config** (`redirects` item). The Global Config dropdown lists only shards you configure via `GLOBAL_CONFIG_REDIRECTS_1`–`_3` connection strings. It does not modify the main headless application.



## Routes



| Route | Marketplace extension point | Purpose |

|-------|----------------------------|---------|

| `/` | Standalone (optional) | Landing + link to dashboard |

| `/dashboard` | Full screen | Pick a Global Config, list/add/edit/delete `redirects` |

| `/api/global-configs` | — | List Global Configs (Vercel API) |

| `/api/redirects` | — | List / create / update / delete `redirects` (purges site redirect cache when configured) |

| `/api/redirects/bulk` | — | `POST` — CSV bulk import: `dryRun: true` previews, otherwise one write + one site cache purge |

| `/api/redirects/revalidate-cache` | — | `POST` — clear `site:global-config:redirects` on the site app (dashboard button) |



## Environment



Copy `.env.local.example` → `.env.local`:



| Variable | Required | Purpose |

|----------|----------|---------|

| `GLOBAL_CONFIG_REDIRECTS_1` … `_3` | Yes (read) | Global Config connection string(s); one per shard you use |

| `VERCEL_API_TOKEN` | Yes (write) | `PATCH /v1/global-config/{id}/items` ([Vercel API](https://vercel.com/docs/global-config/vercel-api)) |

| `GLOBAL_CONFIG_ID` | No | Override `ecfg_…` id if needed (otherwise parsed from the connection string) |

| `VERCEL_TEAM_ID` | Team stores | **Required** `?teamId=` on PATCH when the config is not on your personal Hobby scope |

| `NEXT_PUBLIC_APP_BASE_URL` | Site cache button | Site app origin (e.g. `http://localhost:3000`) |

| `SITECORE_REVALIDATE_SECRET` | Site cache button | Must match the site app; sent as `x-revalidate-secret` |



If PATCH returns `404` / `not_found`, confirm `VERCEL_API_TOKEN` is scoped to the same team as the store and set `VERCEL_TEAM_ID`.



On save/delete, the extension calls **`POST /api/admin/global-config-redirects/revalidate`** when `NEXT_PUBLIC_APP_BASE_URL` and `SITECORE_REVALIDATE_SECRET` are set. You can also use **Purge redirects cache** on the dashboard.


## Local development



```bash

cd extensions/RedirectManager

pnpm install

pnpm dev

```



Open [http://localhost:3000/dashboard](http://localhost:3000/dashboard).



## Redirect shape



```json

{

  "/old-path": {

    "destination": "/new-path",

    "status": 301

  }

}

```



Sources must start with `/` (a missing one is added) and can't contain `?`, `#` or spaces. Destinations are `/path` or `http(s)://…`, without spaces. The form, the API and the CSV import share these rules. Status must be one of `301`, `302`, `303`, `307`, `308` (the site proxy cannot issue other 3xx codes). The form defaults to **302**: browsers remember a 301, so a mistaken 301 keeps working for visitors even after the rule is deleted. Use 301 only for permanent moves.

### Safety checks

- **Redirect loops** (`/a` → `/b` → `/a`, or a path redirecting to itself) are refused on save. In a CSV import, a row that would close a loop is skipped and reported; rows are applied in file order, so the later row of a pair is the one skipped.
- **Concurrent edits:** every read returns a `version` (a fingerprint of the rules). The dashboard sends it back as `expectedVersion` on save, delete and import; if someone changed the rules in between, the API answers `409` and the dashboard reloads the list. API callers that omit `expectedVersion` skip this check. Vercel has no compare-and-swap, so a very small window remains between the check and the write.

### Bulk import (CSV)

Use **Bulk import (CSV)** on the dashboard. Choose a file, review the preview (new / updated / unchanged / skipped / invalid rows; skipped includes loops), then confirm. The import is a single write and a single site cache purge.

```csv
source,destination,status
/old-page,/new-page,301
/old-blog,https://www.example.com/blog,302
```

- Columns: `source`, `destination`, `status` (optional, default `302`). A header row is detected automatically (also `from`/`to`/`code`); without one, columns are read in that order. A first row containing a path or URL (`/…`, `https://…`) is always treated as data, never as a header. Blank lines and lines starting with `#` are ignored. Commas, semicolons, or tabs work as delimiters.
- Allowed statuses: `301`, `302`, `303`, `307`, `308` (the site proxy cannot issue other 3xx codes).
- Sources are paths only: a missing leading `/` is added, a full URL keeps just its path, and sources with a query string, `#`, or spaces are rejected.
- Destinations are `/path` or `http(s)://…`.
- Sources match the way the site matches them: case-insensitive, trailing slash ignored. The first duplicate in a file wins.
- **Overwrite existing** (default on) replaces a rule whose destination or status differs. Turn it off to skip those rows and keep the current rules.
- Limits: 1 MB, 5000 rows per file, and the whole `redirects` item must stay under the 1 MB Global Config limit.


