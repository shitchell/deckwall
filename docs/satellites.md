# Satellites

A **satellite** is a deckwall node that runs sources on another machine, usually
because that machine holds credentials or network access the tablet shouldn't have
(a work laptop on the VPN, for example). The home node (the tablet) pairs with the
satellite and runs selected sources through it. Values come back over HTTP; the
credentials stay on the satellite.

```
tablet (home, :8088) --POST /api/sources/{id}/run, Bearer node token--> laptop (satellite, :8090)
                                                                              |
                                                                    Jira / Azure DevOps
```

## The work satellite example

`examples/satellite-work/` is a ready-made satellite for Jira Cloud and Azure DevOps:

| File | Kind | Returns |
|---|---|---|
| `plugins/jira.py` | `jira-search` | `[{key, title, status, assignee, url, priority}]` |
| `plugins/ado_workitems.py` | `ado-workitems` | `[{id, title, state, type, url}]` |
| `plugins/ado_pipelines.py` | `ado-pipelines` | `[{id, pipeline, result, status, branch, finished, url}]` |
| `config/settings.json` | | `node.role = "satellite"`, `node.name = "libre"` |
| `config/sources/*.json` | | `jira-mine`, `ado-items`, `ado-builds` |

The plugins are read-only (no `ACTIONS`). The example holds **no secrets**.

### Plugin options

| Kind | Option | Default |
|---|---|---|
| `jira-search` | `jql` | `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC` |
| | `max` | 20 (clamped to 1–100) |
| | `fields` | `""`: extra comma-separated Jira field ids, returned raw per issue under `fields` |
| `ado-workitems` | `wiql` | my items not in Closed/Done/Removed, newest change first |
| | `project` | the `ado_project` secret |
| | `max` | 20 (clamped to 1–200) |
| `ado-pipelines` | `project` | the `ado_project` secret |
| | `max` | 10 (clamped to 1–100) |

### Secrets

Set these in the satellite's secrets store (`PUT /api/secrets/{name}` with `{"value": ...}`,
or `deckwall secret set NAME` reading stdin). Never put them in config files.

| Secret | Example | Notes |
|---|---|---|
| `jira_url` | `https://acme.atlassian.net` | |
| `jira_email` | `me@acme.com` | the Atlassian account email |
| `jira_token` | | an Atlassian API token (basic auth `email:token`) |
| `ado_org_url` | `https://dev.azure.com/acme` | |
| `ado_project` | `Platform` | the default project; spaces are fine |
| `ado_pat` | | a PAT with *Work Items: Read* and *Build: Read* (basic auth, empty user) |

### APIs used

- Jira: `GET {jira_url}/rest/api/3/search/jql?jql=…&fields=…&maxResults=N`. The old
  `/rest/api/3/search` endpoint is deprecated. Issue links are `{jira_url}/browse/{key}`.
- ADO work items: `POST {org}/{project}/_apis/wit/wiql?api-version=7.0&$top=N` with
  `{"query": …}`, then `GET {org}/_apis/wit/workitems?ids=…&fields=System.Title,System.State,System.WorkItemType,System.TeamProject&api-version=7.0`.
  The results keep the WIQL order. The default WIQL is org-wide, so links use each item's own
  project: `{org}/{System.TeamProject}/_workitems/edit/{id}`.
- ADO builds: `GET {org}/{project}/_apis/build/builds?$top=N&api-version=7.0`. `branch`
  drops `refs/heads/`, `result` is null while a build runs, and `url` is `_links.web.href`.

### Errors

Every failure raises a `SourceError` whose message names the service and the cause, and
never contains a token:

- `jira: missing secret 'jira_token'` means the secret isn't set.
- `jira search: HTTP 401: …` means bad credentials. Check the email and token pair.
- `ado builds: invalid JSON response (ADO answers with an HTML sign-in page …)` means the
  PAT is wrong, expired or missing a scope. ADO replies `203` with a login page instead
  of a `401`.

## Running a satellite

1. Make a data dir and copy the example into it:
   ```sh
   D=~/.local/share/deckwall-satellite
   mkdir -p "$D"
   cp -r examples/satellite-work/config examples/satellite-work/plugins "$D"/
   ```
2. Start it: `bin/deckwall serve --role satellite --data "$D" --port 8090`.
3. Set the six secrets (see above). Test each source with
   `POST /api/sources/{id}/test` on the satellite before you pair it.
4. Generate the node token: `POST /api/auth/node-token` returns `{"token"}`. It's shown
   only then. Once it's set, `/api/sources/{id}/run` requires `Authorization: Bearer <token>`.

## Pairing from the home node

1. On the home node: `POST /api/nodes/pair` with `{"name": "libre", "url": "http://<laptop-ip>:8090", "token": "<node token>"}`
   (or `deckwall nodes pair libre http://<laptop-ip>:8090 <token>`).
2. Add sources on the home node that point at the satellite with `"node": "libre"`. The
   home node then calls the satellite's `/api/sources/{id}/run` instead of fetching
   locally, so the source `id` must match one on the satellite. The easiest way is to copy
   the satellite's source JSON and add `"node": "libre"`. The home copy still has to pass
   validation, so it keeps its `kind` and `plugin`, but the home node never loads the plugin.
3. Point cards at those sources as usual. For example: `jira-mine` as a list with a count
   chip, `ado-items` as a list, `ado-builds` as a table with result chips.

`GET /api/nodes` on the home node shows whether the satellite is `online`.
