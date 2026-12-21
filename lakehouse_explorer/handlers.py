"""The sidebar's REST API: Trino's catalog, read as the JupyterHub user.

  GET lakehouse-explorer/catalogs                              {"catalogs": [...]}
  GET lakehouse-explorer/schemas?catalog=                      {"schemas": [...]} (without information_schema, system)
  GET lakehouse-explorer/tables?catalog=&schema=               {"tables": [...], "views": [...], "materialized_views": [...]}
  GET lakehouse-explorer/columns?catalog=&schema=&table=       {"columns": [{"name", "type", "partition"}]}
  GET lakehouse-explorer/preview?catalog=&schema=&table=       {"columns": [...], "rows": [[...]]} (first 100 rows)

The catalog queries read information_schema, which Trino answers on the coordinator; only the preview needs a worker.
"""
import asyncio
import json
import os
import re

import tornado
from jupyter_server.base.handlers import APIHandler
from jupyter_server.utils import url_path_join

HOST = os.environ.get("LAKEHOUSE_TRINO_HOST", "trino.lakehouse.svc")
PORT = int(os.environ.get("LAKEHOUSE_TRINO_PORT", "8080"))
SCHEME = os.environ.get("LAKEHOUSE_TRINO_SCHEME", "http")
CATALOGS = [c.strip() for c in os.environ.get("LAKEHOUSE_TRINO_CATALOGS",
                                              os.environ.get("LAKEHOUSE_TRINO_CATALOG", "lake")).split(",") if c.strip()]
PREVIEW_ROWS = 100


def user():
    return os.environ.get("JUPYTERHUB_USER") or os.environ.get("USER") or "notebook"


def lit(s):
    return "'" + str(s).replace("'", "''") + "'"


def ident(*parts):
    return ".".join('"' + str(p).replace('"', '""') + '"' for p in parts)


def run(sql):
    import trino

    conn = trino.dbapi.connect(host=HOST, port=PORT, user=user(), http_scheme=SCHEME, source="lakehouse-explorer")
    try:
        cur = conn.cursor()
        cur.execute(sql)
        rows = cur.fetchall()
        return [d[0] for d in cur.description or []], rows
    finally:
        conn.close()


def schemas(catalog):
    _, rows = run(f"SELECT schema_name FROM {ident(catalog)}.information_schema.schemata "
                  "WHERE schema_name NOT IN ('information_schema', 'system') ORDER BY schema_name")
    return {"schemas": [r[0] for r in rows]}


def tables(catalog, schema):
    _, rows = run(f"SELECT table_name, table_type FROM {ident(catalog)}.information_schema.tables "
                  f"WHERE table_schema = {lit(schema)} ORDER BY table_name")
    try:
        _, mv = run("SELECT name FROM system.metadata.materialized_views "
                    f"WHERE catalog_name = {lit(catalog)} AND schema_name = {lit(schema)}")
        mviews = {r[0] for r in mv}
    except Exception:  # noqa: BLE001 - a catalog without materialized views
        mviews = set()
    return {"tables": [n for n, t in rows if t != "VIEW" and n not in mviews],
            "views": [n for n, t in rows if t == "VIEW" and n not in mviews],
            "materialized_views": sorted(mviews)}


def partition_columns(catalog, schema, table):
    """Column names in the table's partitioning, from SHOW CREATE TABLE: ARRAY['month', 'day'] or ARRAY['year(obs_date)']"""
    try:
        _, rows = run(f"SHOW CREATE TABLE {ident(catalog, schema, table)}")
    except Exception:  # noqa: BLE001 - views, or a connector without SHOW CREATE TABLE
        return set()
    m = re.search(r"partitioning\s*=\s*ARRAY\[(.*?)\]", rows[0][0] if rows else "", re.S)
    if not m:
        return set()
    names = set()
    for field in re.findall(r"'((?:[^']|'')*)'", m.group(1)):
        inner = re.search(r"\(\s*\"?([^,\")]+)\"?", field)              # year(obs_date), bucket(id, 16)
        names.add((inner.group(1) if inner else field).strip('"').lower())
    return names


def columns(catalog, schema, table):
    _, rows = run(f"SELECT column_name, data_type FROM {ident(catalog)}.information_schema.columns "
                  f"WHERE table_schema = {lit(schema)} AND table_name = {lit(table)} ORDER BY ordinal_position")
    parts = partition_columns(catalog, schema, table)
    return {"columns": [{"name": n, "type": t, "partition": n.lower() in parts} for n, t in rows]}


def preview(catalog, schema, table):
    cols, rows = run(f"SELECT * FROM {ident(catalog, schema, table)} LIMIT {PREVIEW_ROWS}")
    return {"columns": cols, "rows": [list(r) for r in rows]}


class _Handler(APIHandler):
    fn = None
    args = ()

    @tornado.web.authenticated
    async def get(self):
        catalog = self.get_argument("catalog", CATALOGS[0])
        if catalog not in CATALOGS:
            raise tornado.web.HTTPError(400, "unknown catalog %s", catalog)
        values = [catalog] + [self.get_argument(a) for a in self.args]
        try:
            data = await asyncio.to_thread(type(self).fn, *values)
        except Exception as e:  # noqa: BLE001 - Trino's error, shown in the sidebar
            raise tornado.web.HTTPError(502, "%s", getattr(e, "message", None) or str(e)) from e
        self.finish(json.dumps(data, default=str))


class Catalogs(APIHandler):
    @tornado.web.authenticated
    def get(self):
        self.finish(json.dumps({"catalogs": CATALOGS}))


def _h(f, *args):
    return type(f.__name__.title(), (_Handler,), {"fn": staticmethod(f), "args": args})


def setup(web_app):
    base = url_path_join(web_app.settings["base_url"], "lakehouse-explorer")
    web_app.add_handlers(".*$", [
        (url_path_join(base, "catalogs"), Catalogs),
        (url_path_join(base, "schemas"), _h(schemas)),
        (url_path_join(base, "tables"), _h(tables, "schema")),
        (url_path_join(base, "columns"), _h(columns, "schema", "table")),
        (url_path_join(base, "preview"), _h(preview, "schema", "table")),
    ])
