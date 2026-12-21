"""Jupyter server extension: Trino in jupyterlab-sql-explorer's Database sidebar, with the lakehouse preset.

jupyterlab-sql-explorer browses MySQL, PostgreSQL, Oracle, Hive and SQLite, each with its own catalog queries
(db.py), keyed by a connection type code. This adds type "7", Trino, at server start: an engine that connects as the
JupyterHub user with no password prompt (the lakehouse's Trino has no sign-in inside the cluster), Trino's schema, table
and column queries, and statements run without a transaction. It also presets one fixed connection, "lakehouse" (Trino
catalog lake), through the explorer's own DB_<name> environment variables. The frontend uses the type code only for the
connection's icon, so Trino shows the generic one.
"""
import base64
import json
import os

__version__ = "0.1.0"

DB_TRINO = "7"
# the preset connection; each value can be overridden from the environment of the Jupyter server
LAKEHOUSE = {"db_id": os.environ.get("LAKEHOUSE_EXPLORER_ID", "lakehouse"),
             "name": os.environ.get("LAKEHOUSE_EXPLORER_NAME", "Lakehouse (Trino, catalog lake)"),
             "db_type": DB_TRINO,
             "db_host": os.environ.get("LAKEHOUSE_TRINO_HOST", "trino.lakehouse.svc"),
             "db_port": int(os.environ.get("LAKEHOUSE_TRINO_PORT", "8080")),
             "db_name": os.environ.get("LAKEHOUSE_TRINO_CATALOG", "lake")}


def _q(s):
    return str(s).replace("'", "''")


def _patch():
    import sqlalchemy
    from jupyterlab_sql_explorer import comments, db, engine

    engines = {}
    orig_engine, orig_check = engine._getSQL_engine, engine.check_pass
    orig_tables, orig_columns, orig_exec = db.get_schema_or_table, db.get_column_info, db.query_exec

    def is_trino(dbid):
        info = engine._getDbInfo(dbid)
        return info is not None and str(info.get("db_type")) == DB_TRINO

    def get_engine(dbid, info, usedb=None):
        if str(info.get("db_type")) != DB_TRINO:
            return orig_engine(dbid, info, usedb)
        user = info.get("db_user") or os.environ.get("JUPYTERHUB_USER", "notebook")
        url = f"trino://{user}@{info['db_host']}:{info.get('db_port', 8080)}/{info.get('db_name', 'lake')}"
        if usedb:
            url += f"/{usedb}"
        if url not in engines:
            engines[url] = sqlalchemy.create_engine(url, connect_args={"source": "jupyterlab-sql-explorer"})
        return engines[url]

    def check_pass(dbid):
        return (True, None) if is_trino(dbid) else orig_check(dbid)

    def schema_or_table(dbid, schema):
        if not is_trino(dbid):
            return orig_tables(dbid, schema)
        if schema is None:
            rows = db.query(dbid, "SHOW SCHEMAS")
            return comments.match_schema(dbid, [{"name": r[0], "desc": "", "type": "db"} for r in rows
                                                 if r[0] != "information_schema"])
        rows = db.query(dbid, "SELECT table_name, table_type FROM information_schema.tables "
                              f"WHERE table_schema = '{_q(schema)}' ORDER BY table_name")
        return comments.match_table(dbid, schema, [{"name": r[0], "desc": "", "type": "table",
                                                    "subtype": "V" if r[1] == "VIEW" else "T"} for r in rows])

    def column_info(dbid, schema, tbl):
        if not is_trino(dbid):
            return orig_columns(dbid, schema, tbl)
        rows = db.query(dbid, "SELECT column_name, data_type FROM information_schema.columns "
                              f"WHERE table_schema = '{_q(schema)}' AND table_name = '{_q(tbl)}' ORDER BY ordinal_position")
        return comments.match_column(dbid, schema, tbl, [{"name": r[0], "desc": r[1], "type": "col"} for r in rows])

    def query_exec(dbid, sql, **kwargs):
        if not is_trino(dbid):
            return orig_exec(dbid, sql, **kwargs)
        ok, sql = db.set_limit(sql, 10000)
        if not ok:
            raise Exception(sql)
        with engine.getEngine(dbid, kwargs.get("db")).connect() as conn:     # no transaction: Trino doesn't need one
            result = conn.exec_driver_sql(sql)
            if result.returns_rows:
                from jupyterlab_sql_explorer.serializer import make_row_serializable
                return {"columns": list(result.keys()), "data": [make_row_serializable(r) for r in result]}
        return {}

    engine._getSQL_engine, engine.check_pass = get_engine, check_pass
    db.get_schema_or_table, db.get_column_info, db.query_exec = schema_or_table, column_info, query_exec
    os.environ.setdefault("DB_" + LAKEHOUSE["db_id"], base64.b64encode(json.dumps(LAKEHOUSE).encode()).decode())


def _jupyter_server_extension_points():
    return [{"module": "lakehouse_explorer"}]


def _load_jupyter_server_extension(server_app):
    _patch()
    server_app.log.info("lakehouse_explorer: Trino added to jupyterlab-sql-explorer, connection 'lakehouse' preset")
