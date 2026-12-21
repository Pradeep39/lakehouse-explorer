"""lakehouse-explorer: a Lakehouse sidebar for JupyterLab, a tree of a Trino catalog.

catalog > schemas > Tables / Views / Materialized Views > columns (with their types, partition columns marked), loaded
as you expand. A table's context menu previews its first rows or adds a %%sql cell to the notebook. The frontend is a
prebuilt JupyterLab extension; this module is its server side (handlers.py), Trino as the JupyterHub user.
"""
__version__ = "0.2.0"


def _jupyter_labextension_paths():
    return [{"src": "labextension", "dest": "lakehouse-explorer"}]


def _jupyter_server_extension_points():
    return [{"module": "lakehouse_explorer"}]


def _load_jupyter_server_extension(server_app):
    from . import handlers

    handlers.setup(server_app.web_app)
    server_app.log.info("lakehouse_explorer: Trino %s:%s, catalogs %s", handlers.HOST, handlers.PORT,
                        ", ".join(handlers.CATALOGS))
