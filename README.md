# lakehouse-explorer

A **Lakehouse** sidebar for JupyterLab 4: a tree of a Trino catalog, loaded as you expand it. Built for the notebooks of
[pradeepr.cloud](https://pradeepr.cloud)'s private cloud, where the catalog is `lake`, the lakehouse's Iceberg tables
in RustFS's REST catalog, but it works with any Trino.

```
v ⛁ lake
  v ⛁ noaa_gold
    v Tables                5
        ▦ daily_by_calendar_day
        ▦ dim_station
          ...
    > Views                 1
  > ⛁ noaa_silver
```

* **catalog › schema › Tables / Views / Materialized Views › table › columns**, each column with its type; partition
  columns are marked (`int · partition`). Materialized Views only shows up in schemas that have some.
* **Click** a row to expand or collapse it. **Double-click** a table or view to add a `%%sql` cell below the active
  one in the notebook ([JupySQL](https://jupysql.ploomber.io)):

  ```
  %%sql
  SELECT *
  FROM noaa_gold.dim_station
  LIMIT 10
  ```

* **Right-click** a table for *Preview First 100 Rows* (in a tab), *New %%sql Cell in Notebook* and *Copy Name*.
* The keyboard works as in the file browser: arrow keys move and expand, Enter or Space toggles, Ctrl/Cmd+Enter adds the cell.
* **Refresh** (toolbar) reloads what is open, keeping it open; **Collapse all** folds the tree.

## Install

The wheel carries the prebuilt frontend, so no Node.js is needed:

```sh
pip install https://github.com/Pradeep39/lakehouse-explorer/releases/download/v0.2.0/lakehouse_explorer-0.2.0-py3-none-any.whl
```

Restart JupyterLab; the sidebar's icon is on the left.

## How it works

The frontend calls a small REST API of its own server extension (`lakehouse_explorer/handlers.py`), which queries
Trino with the [Trino Python client](https://github.com/trinodb/trino-python-client) as the JupyterHub user
(`JUPYTERHUB_USER`), with no password (the lakehouse's Trino has no sign-in inside the cluster):

| Endpoint (under `lakehouse-explorer/`) | Trino |
|---|---|
| `catalogs` | the configured catalogs |
| `schemas?catalog=` | `information_schema.schemata` |
| `tables?catalog=&schema=` | `information_schema.tables`, materialized views from `system.metadata.materialized_views` |
| `columns?catalog=&schema=&table=` | `information_schema.columns`; partition columns from `SHOW CREATE TABLE` |
| `preview?catalog=&schema=&table=` | `SELECT * ... LIMIT 100` |

The catalog queries run on Trino's coordinator; only the preview needs a worker, so with workers scaled to zero the
first preview waits for one to start.

## Configuration

Environment variables of the Jupyter server, all optional:

| Variable | Default |
|---|---|
| `LAKEHOUSE_TRINO_HOST` | `trino.lakehouse.svc` |
| `LAKEHOUSE_TRINO_PORT` | `8080` |
| `LAKEHOUSE_TRINO_SCHEME` | `http` |
| `LAKEHOUSE_TRINO_CATALOGS` | `lake` (comma-separated for more than one; `LAKEHOUSE_TRINO_CATALOG` also works) |

## Build

```sh
pip install build "jupyterlab>=4.5,<5"
python -m build        # runs jlpm build:prod, the wheel in dist/
```

The `build` workflow does the same on every push, checks that a fresh JupyterLab loads both halves, and attaches the
wheel to a release for each `v*` tag.

Version 0.1.0 was a different design: Trino for
[jupyterlab-sql-explorer](https://github.com/groupnotes/jupyterlab-sql-explorer)'s Database sidebar, by patching its
server side. 0.2.0 replaces it with its own frontend and no longer needs that extension.

## License

MIT
