// Lakehouse sidebar: a tree of a Trino catalog, loaded as you expand it.
//   catalog > schema > Tables / Views / Materialized Views > table > columns
// Click a row to expand or collapse it; double-click a table to add a %%sql cell to the notebook; right-click a table
// to preview its first rows, add the cell, or copy its name. Arrow keys move through the tree as in a file browser.
import { ILayoutRestorer, JupyterFrontEnd, JupyterFrontEndPlugin } from '@jupyterlab/application';
import { Clipboard, MainAreaWidget, Notification } from '@jupyterlab/apputils';
import { URLExt } from '@jupyterlab/coreutils';
import { INotebookTracker, NotebookActions } from '@jupyterlab/notebook';
import { ServerConnection } from '@jupyterlab/services';
import { caretRightIcon, collapseAllIcon, LabIcon, refreshIcon, Toolbar, ToolbarButton } from '@jupyterlab/ui-components';
import { Panel, Widget } from '@lumino/widgets';

const ID = 'lakehouse-explorer';

// ---------------------------------------------------------------- icons (stroke = currentColor, coloured by CSS)
const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" ` +
  `stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const catalogIcon = new LabIcon({
  name: `${ID}:catalog`,
  svgstr: svg(
    '<path d="M8 1.8 11.2 6H4.8z" fill="currentColor" fill-opacity=".35"/>' +
      '<path d="M1.5 7.2h13"/><path d="M4.8 7.2 6 11.6 8 14.2l2-2.6 1.2-4.4"/>'
  )
});
const schemaIcon = new LabIcon({
  name: `${ID}:schema`,
  svgstr: svg(
    '<ellipse cx="8" cy="3.6" rx="5" ry="1.9"/><path d="M3 3.6v8.8c0 1 2.2 1.9 5 1.9s5-.9 5-1.9V3.6"/>' +
      '<path d="M3 8c0 1 2.2 1.9 5 1.9s5-.9 5-1.9"/>'
  )
});
const tableIcon = new LabIcon({
  name: `${ID}:table`,
  svgstr: svg('<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.2"/><path d="M1.8 6.3h12.4M1.8 9.7h12.4M6.2 6.3v6.9"/>')
});
const viewIcon = new LabIcon({
  name: `${ID}:view`,
  svgstr: svg('<path d="M1.3 8s2.5-4.5 6.7-4.5S14.7 8 14.7 8s-2.5 4.5-6.7 4.5S1.3 8 1.3 8z"/><circle cx="8" cy="8" r="2"/>')
});
const mviewIcon = new LabIcon({
  name: `${ID}:mview`,
  svgstr: svg(
    '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.2"/><path d="M1.8 6.3h12.4"/>' +
      '<path d="M4.5 10s1.5-2 3.5-2 3.5 2 3.5 2-1.5 2-3.5 2-3.5-2-3.5-2z"/>'
  )
});
const columnIcon = new LabIcon({
  name: `${ID}:column`,
  svgstr: svg('<rect x="5.2" y="2" width="5.6" height="12" rx="1"/><path d="M5.2 6h5.6M5.2 10h5.6"/>')
});

// ---------------------------------------------------------------- server API
async function api<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const settings = ServerConnection.makeSettings();
  const query = new URLSearchParams(params).toString();
  const url = URLExt.join(settings.baseUrl, ID, path) + (query ? `?${query}` : '');
  const response = await ServerConnection.makeRequest(url, {}, settings);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.message || response.statusText || `HTTP ${response.status}`);
  }
  return body as T;
}

// ---------------------------------------------------------------- the tree's model
type Kind = 'catalog' | 'schema' | 'group' | 'table' | 'view' | 'mview' | 'column' | 'message';
const ICONS: Partial<Record<Kind, LabIcon>> = {
  catalog: catalogIcon,
  schema: schemaIcon,
  table: tableIcon,
  view: viewIcon,
  mview: mviewIcon,
  column: columnIcon
};

interface INode {
  key: string;
  kind: Kind;
  label: string;
  detail?: string;
  badge?: string; // a short tag after the detail, its meaning in the row's tooltip
  catalog: string;
  schema?: string;
  table?: string;
  parent?: INode;
  children?: INode[];
  load?: () => Promise<INode[]>; // expandable nodes; children are loaded on first expand
  expanded: boolean;
  loading: boolean;
  error?: boolean;
}

const isRelation = (n: INode) => n.kind === 'table' || n.kind === 'view' || n.kind === 'mview';
const qualified = (n: INode) => `${n.schema}.${n.table}`;

function node(parent: INode | undefined, kind: Kind, label: string, extra: Partial<INode> = {}): INode {
  return {
    key: `${parent ? parent.key + '/' : ''}${kind}:${label}`,
    kind,
    label,
    catalog: parent ? parent.catalog : label,
    schema: parent?.schema,
    table: parent?.table,
    parent,
    expanded: false,
    loading: false,
    ...extra
  };
}

function catalogNode(catalog: string): INode {
  const c = node(undefined, 'catalog', catalog);
  c.load = async () => {
    const r = await api<{ schemas: string[] }>('schemas', { catalog });
    return r.schemas.map(s => schemaNode(c, s));
  };
  return c;
}

function schemaNode(parent: INode, schema: string): INode {
  const s = node(parent, 'schema', schema, { schema });
  s.load = async () => {
    const r = await api<{ tables: string[]; views: string[]; materialized_views: string[] }>('tables', {
      catalog: s.catalog,
      schema
    });
    const groups: [string, Kind, string[]][] = [
      ['Tables', 'table', r.tables],
      ['Views', 'view', r.views],
      ['Materialized Views', 'mview', r.materialized_views]
    ];
    return groups
      .filter(([, kind, names]) => names.length > 0 || kind !== 'mview')
      .map(([label, kind, names]) => {
        const g = node(s, 'group', label, { detail: String(names.length) });
        const children = names.map(t => relationNode(g, kind, t));
        g.load = async () => (children.length ? children : [node(g, 'message', 'none')]);
        return g;
      });
  };
  return s;
}

function relationNode(parent: INode, kind: Kind, table: string): INode {
  const t = node(parent, kind, table, { table });
  t.load = async () => {
    const r = await api<{ columns: { name: string; type: string; partition: boolean }[] }>('columns', {
      catalog: t.catalog,
      schema: t.schema!,
      table
    });
    return r.columns.map(c => node(t, 'column', c.name, { detail: c.type, badge: c.partition ? 'P' : undefined }));
  };
  return t;
}

// ---------------------------------------------------------------- the sidebar
class LakehouseTree extends Widget {
  private roots: INode[] = [];
  private byKey = new Map<string, INode>();
  private selected?: string;
  /** the node a context menu was opened on, for the commands */
  contextNode?: INode;

  constructor(private onOpen: (n: INode) => void) {
    super();
    this.addClass('lhx-tree');
    this.node.setAttribute('role', 'tree');
    this.node.setAttribute('aria-label', 'Lakehouse catalog');
    this.node.addEventListener('click', e => this.onClick(e));
    this.node.addEventListener('keydown', e => this.onKey(e));
    this.node.addEventListener('contextmenu', e => {
      this.contextNode = this.nodeAt(e.target);
      if (this.contextNode) {
        this.select(this.contextNode, false);
      }
    });
  }

  async refresh(): Promise<void> {
    const open = new Set<string>();
    const walk = (ns: INode[]) =>
      ns.forEach(n => {
        if (n.expanded) {
          open.add(n.key);
          walk(n.children || []);
        }
      });
    walk(this.roots);
    try {
      const r = await api<{ catalogs: string[] }>('catalogs');
      this.roots = r.catalogs.map(catalogNode);
    } catch (e) {
      this.roots = [node(undefined, 'message', `Lakehouse unavailable: ${(e as Error).message}`, { error: true })];
    }
    if (open.size === 0) {
      this.roots.forEach(n => open.add(n.key)); // first time: the catalogs open on their schemas
    }
    this.render();
    // re-open what was open, level by level, as the nodes come back
    const reopen = async (ns: INode[]): Promise<void> => {
      await Promise.all(
        ns.filter(n => open.has(n.key) && n.load).map(async n => {
          await this.expand(n);
          await reopen(n.children || []);
        })
      );
    };
    await reopen(this.roots);
  }

  collapseAll(): void {
    const walk = (ns: INode[]) => ns.forEach(n => ((n.expanded = false), walk(n.children || [])));
    walk(this.roots);
    this.render();
  }

  private async expand(n: INode): Promise<void> {
    if (!n.load || n.loading) {
      return;
    }
    n.expanded = true;
    if (!n.children) {
      n.loading = true;
      this.render();
      try {
        n.children = await n.load();
      } catch (e) {
        n.children = [node(n, 'message', (e as Error).message, { error: true })];
      }
      n.loading = false;
    }
    this.render();
  }

  private collapse(n: INode): void {
    n.expanded = false;
    if (n.children?.some(c => c.error)) {
      n.children = undefined; // try again on the next expand
    }
    this.render();
  }

  private toggle(n: INode): void {
    if (n.expanded) {
      this.collapse(n);
    } else {
      void this.expand(n);
    }
  }

  private nodeAt(target: EventTarget | null): INode | undefined {
    const row = (target as HTMLElement | null)?.closest?.('.lhx-row') as HTMLElement | null;
    return row ? this.byKey.get(row.dataset.key || '') : undefined;
  }

  private select(n: INode, focus = true): void {
    this.selected = n.key;
    this.node.querySelectorAll('.lhx-row.jp-mod-selected').forEach(r => r.classList.remove('jp-mod-selected'));
    const row = this.rowOf(n);
    row?.classList.add('jp-mod-selected');
    this.node.querySelectorAll('.lhx-row[tabindex="0"]').forEach(r => r.setAttribute('tabindex', '-1'));
    row?.setAttribute('tabindex', '0');
    if (focus) {
      row?.focus();
    }
  }

  private rowOf(n: INode): HTMLElement | null {
    return this.node.querySelector(`.lhx-row[data-key="${CSS.escape(n.key)}"]`);
  }

  private onClick(e: MouseEvent): void {
    const n = this.nodeAt(e.target);
    if (!n) {
      return;
    }
    this.select(n);
    // a double-click on a table adds its cell; the browser's dblclick event can't be used, because the first click
    // re-renders the row it was aimed at, so count the clicks instead and undo the first click's expand
    if (e.detail === 2 && isRelation(n)) {
      if (n.expanded) {
        this.collapse(n);
      }
      this.onOpen(n);
    } else if (e.detail === 1 && n.load) {
      this.toggle(n);
    }
  }

  private visible(): INode[] {
    const out: INode[] = [];
    const walk = (ns: INode[]) =>
      ns.forEach(n => {
        out.push(n);
        if (n.expanded && n.children) {
          walk(n.children);
        }
      });
    walk(this.roots);
    return out;
  }

  private onKey(e: KeyboardEvent): void {
    const n = this.nodeAt(e.target);
    if (!n) {
      return;
    }
    const rows = this.visible();
    const i = rows.indexOf(n);
    switch (e.key) {
      case 'ArrowDown':
        if (i < rows.length - 1) {
          this.select(rows[i + 1]);
        }
        break;
      case 'ArrowUp':
        if (i > 0) {
          this.select(rows[i - 1]);
        }
        break;
      case 'ArrowRight':
        if (n.load && !n.expanded) {
          void this.expand(n);
        } else if (n.expanded && n.children?.length) {
          this.select(n.children[0]);
        }
        break;
      case 'ArrowLeft':
        if (n.expanded) {
          this.collapse(n);
        } else if (n.parent) {
          this.select(n.parent);
        }
        break;
      case 'Enter':
        if (isRelation(n) && (e.metaKey || e.ctrlKey)) {
          this.onOpen(n);
        } else if (n.load) {
          this.toggle(n);
        }
        break;
      case ' ':
        if (n.load) {
          this.toggle(n);
        }
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  private render(): void {
    const scroll = this.node.scrollTop;
    const hadFocus = this.node.contains(document.activeElement);
    this.byKey.clear();
    const frag = document.createDocumentFragment();
    const add = (n: INode, depth: number) => {
      this.byKey.set(n.key, n);
      const row = document.createElement('div');
      row.className = `lhx-row lhx-${n.kind}${n.error ? ' lhx-error' : ''}`;
      row.dataset.key = n.key;
      row.dataset.kind = n.kind;
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', String(depth + 1));
      row.setAttribute('tabindex', '-1');
      row.style.paddingLeft = `${4 + depth * 16}px`;
      if (n.load) {
        row.setAttribute('aria-expanded', String(n.expanded));
      }
      if (n.key === this.selected) {
        row.classList.add('jp-mod-selected');
      }
      const caret = document.createElement('span');
      caret.className = 'lhx-caret';
      if (n.load) {
        caretRightIcon.element({ container: caret });
        if (n.expanded) {
          caret.classList.add('lhx-open');
        }
      }
      row.appendChild(caret);
      const icon = ICONS[n.kind];
      if (icon) {
        const holder = document.createElement('span');
        holder.className = 'lhx-icon';
        icon.element({ container: holder });
        row.appendChild(holder);
      }
      const label = document.createElement('span');
      label.className = 'lhx-label';
      label.textContent = n.label;
      row.appendChild(label);
      if (n.detail || n.loading) {
        const detail = document.createElement('span');
        detail.className = 'lhx-detail';
        detail.textContent = n.loading ? 'loading…' : n.detail!;
        row.appendChild(detail);
      }
      if (n.badge) {
        const badge = document.createElement('span');
        badge.className = 'lhx-badge';
        badge.textContent = n.badge;
        row.appendChild(badge);
      }
      row.title =
        n.kind === 'column'
          ? `${n.label}: ${n.detail}${n.badge ? ' (partition column)' : ''}`
          : isRelation(n)
            ? `${n.catalog}.${qualified(n)}\nDouble-click: new %%sql cell · right-click: preview, copy`
            : n.label;
      frag.appendChild(row);
      if (n.expanded && n.children) {
        n.children.forEach(c => add(c, depth + 1));
      }
    };
    this.roots.forEach(n => add(n, 0));
    this.node.replaceChildren(frag);
    const first = this.node.querySelector('.lhx-row.jp-mod-selected') || this.node.querySelector('.lhx-row');
    first?.setAttribute('tabindex', '0');
    if (hadFocus) {
      (first as HTMLElement | null)?.focus({ preventScroll: true });
    }
    this.node.scrollTop = scroll;
  }
}

// ---------------------------------------------------------------- the preview tab
function previewWidget(n: INode): MainAreaWidget {
  const content = new Widget();
  content.addClass('lhx-preview');
  content.node.textContent = `Running SELECT * FROM ${qualified(n)} LIMIT 100 on Trino (the first query of the night waits for a worker to start)…`;
  const widget = new MainAreaWidget({ content });
  widget.id = `${ID}-preview-${n.catalog}-${qualified(n)}`;
  widget.title.label = n.table!;
  widget.title.caption = `${n.catalog}.${qualified(n)}, first 100 rows`;
  widget.title.icon = tableIcon;
  widget.title.closable = true;
  api<{ columns: string[]; rows: unknown[][] }>('preview', { catalog: n.catalog, schema: n.schema!, table: n.table! })
    .then(r => {
      const table = document.createElement('table');
      const head = table.createTHead().insertRow();
      r.columns.forEach(c => {
        const th = document.createElement('th');
        th.textContent = c;
        head.appendChild(th);
      });
      const body = table.createTBody();
      r.rows.forEach(values => {
        const tr = body.insertRow();
        values.forEach(v => {
          const td = tr.insertCell();
          td.textContent = v === null ? 'NULL' : String(v);
          if (v === null) {
            td.className = 'lhx-null';
          }
        });
      });
      const caption = document.createElement('div');
      caption.className = 'lhx-caption';
      caption.textContent = `${n.catalog}.${qualified(n)}: ${r.rows.length} rows shown`;
      content.node.replaceChildren(caption, table);
    })
    .catch(e => {
      content.node.textContent = `Preview failed: ${(e as Error).message}`;
      content.node.classList.add('lhx-error');
    });
  return widget;
}

// ---------------------------------------------------------------- the plugin
const plugin: JupyterFrontEndPlugin<void> = {
  id: `${ID}:plugin`,
  description: 'A Lakehouse sidebar: a tree of a Trino catalog',
  autoStart: true,
  optional: [ILayoutRestorer, INotebookTracker],
  activate: (app: JupyterFrontEnd, restorer: ILayoutRestorer | null, notebooks: INotebookTracker | null) => {
    const { commands, shell } = app;

    const insertCell = (n: INode) => {
      const panel = notebooks?.currentWidget;
      if (!panel) {
        Notification.info('Open a notebook first: the query goes into a new cell below the active one.', {
          autoClose: 4000
        });
        return;
      }
      NotebookActions.insertBelow(panel.content);
      const cell = panel.content.activeCell;
      if (cell) {
        cell.model.sharedModel.setSource(`%%sql\nSELECT *\nFROM ${qualified(n)}\nLIMIT 10`);
      }
      shell.activateById(panel.id);
      panel.content.mode = 'edit';
    };

    const tree = new LakehouseTree(insertCell);
    const toolbar = new Toolbar();
    toolbar.addClass('lhx-toolbar');
    const title = new Widget();
    title.addClass('lhx-title');
    title.node.textContent = 'Lakehouse';
    toolbar.addItem('title', title);
    toolbar.addItem('spacer', Toolbar.createSpacerItem());
    toolbar.addItem(
      'collapse',
      new ToolbarButton({ icon: collapseAllIcon, tooltip: 'Collapse all', onClick: () => tree.collapseAll() })
    );
    toolbar.addItem(
      'refresh',
      new ToolbarButton({ icon: refreshIcon, tooltip: 'Refresh (new tables, views, columns)', onClick: () => void tree.refresh() })
    );

    const sidebar = new Panel();
    sidebar.id = ID;
    sidebar.addClass('lhx-sidebar');
    sidebar.title.icon = catalogIcon;
    sidebar.title.caption = 'Lakehouse';
    sidebar.addWidget(toolbar);
    sidebar.addWidget(tree);
    shell.add(sidebar, 'left', { rank: 600 });
    restorer?.add(sidebar, ID);
    void tree.refresh();

    const target = () => tree.contextNode;
    const relation = { isVisible: () => !!target() && isRelation(target()!) };
    commands.addCommand(`${ID}:preview`, {
      label: 'Preview First 100 Rows',
      ...relation,
      execute: () => {
        const n = target();
        if (n) {
          const existing = Array.from(shell.widgets('main')).find(w => w.id === `${ID}-preview-${n.catalog}-${qualified(n)}`);
          if (existing) {
            existing.dispose();
          }
          shell.add(previewWidget(n), 'main');
        }
      }
    });
    commands.addCommand(`${ID}:insert`, {
      label: 'New %%sql Cell in Notebook',
      ...relation,
      execute: () => target() && insertCell(target()!)
    });
    commands.addCommand(`${ID}:copy`, {
      label: 'Copy Name',
      isVisible: () => !!target() && ['schema', 'table', 'view', 'mview', 'column', 'catalog'].includes(target()!.kind),
      execute: () => {
        const n = target();
        if (n) {
          Clipboard.copyToSystem(
            n.kind === 'catalog' ? n.catalog : n.kind === 'schema' ? n.schema! : n.kind === 'column' ? n.label : qualified(n)
          );
        }
      }
    });
    commands.addCommand(`${ID}:refresh`, {
      label: 'Refresh',
      icon: refreshIcon,
      execute: () => tree.refresh()
    });
    const selector = '.lhx-tree .lhx-row';
    app.contextMenu.addItem({ command: `${ID}:preview`, selector, rank: 1 });
    app.contextMenu.addItem({ command: `${ID}:insert`, selector, rank: 2 });
    app.contextMenu.addItem({ command: `${ID}:copy`, selector, rank: 3 });
    app.contextMenu.addItem({ command: `${ID}:refresh`, selector, rank: 4 });
  }
};

export default plugin;
