# lakehouse-explorer

Trino in [jupyterlab-sql-explorer](https://github.com/groupnotes/jupyterlab-sql-explorer)'s Database sidebar, with one
connection preset: browse a Trino catalog (schemas, tables and views, columns) and query it from JupyterLab, with
nothing to configure. Built for the notebooks of [pradeepr.cloud](https://pradeepr.cloud)'s private cloud, where the
catalog is `lake`, the lakehouse's Iceberg tables in RustFS's REST catalog.

```sh
pip install git+https://github.com/Pradeep39/lakehouse-explorer
```

Restart JupyterLab, open the Database sidebar, and the connection **lakehouse** is there.

## What it does

jupyterlab-sql-explorer 0.2.1 browses MySQL, PostgreSQL, Oracle, Hive and SQLite: each has its own catalog queries,
keyed by a connection type code, and Trino isn't one of them. This package is a Jupyter server extension that adds
type `7`, Trino, when the server starts:

| Explorer function | For Trino |
|---|---|
| engine | `trino://<user>@<host>:<port>/<catalog>[/<schema>]` through SQLAlchemy, as the JupyterHub user (`JUPYTERHUB_USER`), no password prompt |
| schemas | `SHOW SCHEMAS` (without `information_schema`) |
| tables and views | `information_schema.tables`, views marked as views |
| columns | `information_schema.columns`, with each column's type |
| SQL console | statements run without a transaction (Trino doesn't need one); the explorer's row limit still applies |

It also presets one fixed connection through the explorer's own mechanism (a `DB_<id>` environment variable holding
the connection as base64 JSON). The frontend uses the type code only to pick an icon, so Trino shows the generic one;
no frontend change is needed.

## Configuration

Environment variables of the Jupyter server, all optional:

| Variable | Default |
|---|---|
| `LAKEHOUSE_EXPLORER_ID` | `lakehouse` |
| `LAKEHOUSE_EXPLORER_NAME` | `Lakehouse (Trino, catalog lake)` |
| `LAKEHOUSE_TRINO_HOST` | `trino.lakehouse.svc` |
| `LAKEHOUSE_TRINO_PORT` | `8080` |
| `LAKEHOUSE_TRINO_CATALOG` | `lake` |

The connection assumes a Trino without authentication, reachable only inside the cluster (a user name, no password).
Connections added in the sidebar with the other types work as before.

## Where it runs

The notebook images in [Pradeep39/jupyter-images](https://github.com/Pradeep39/jupyter-images) (`manim-notebook` and
`pytorch-manim`) install it next to jupyterlab_sql_editor's `%%trino` and `%%sparksql` magics.

## License

MIT, see [LICENSE](LICENSE).
