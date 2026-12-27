// The right-hand panel: workspace files, what commands Atlas runs, and its plan.
// All text is inserted with textContent, never as HTML.
'use strict';
window.panel = (() => {
  const $ = (id) => document.getElementById(id);
  const panel = $('panel');
  const runs = new Map();

  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };

  function tab(name) {
    for (const b of panel.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === name);
    for (const s of panel.querySelectorAll('[data-pane]')) s.hidden = s.dataset.pane !== name;
  }

  function open(value) {
    panel.hidden = !value;
    document.body.classList.toggle('panel-open', value);
    $('panelButton').setAttribute('aria-expanded', String(value));
    if (value) refresh();
  }

  // ── Files ───────────────────────────────────────────────────────
  const opened = new Set(); // folders to keep open across refreshes

  async function fill(container, dir) {
    const result = await window.atlas.list(dir);
    if (result.error) return container.replaceChildren(el('div', result.error, 'empty'));
    const nodes = result.entries.map((e) => {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (!e.dir) {
        const file = el('button', e.name, 'file');
        file.addEventListener('click', () => show(rel));
        return file;
      }
      const folder = el('details');
      const children = el('div', undefined, 'children');
      folder.append(el('summary', `${e.name}/`), children);
      folder.addEventListener('toggle', () => {
        if (folder.open) {
          opened.add(rel);
          fill(children, rel);
        } else opened.delete(rel);
      });
      if (opened.has(rel)) folder.open = true;
      return folder;
    });
    if (result.more) nodes.push(el('div', `… ${result.more} more`, 'empty'));
    container.replaceChildren(...(nodes.length ? nodes : [el('div', '(empty)', 'empty')]));
  }

  let showing = '';
  async function show(rel) {
    showing = rel;
    const result = await window.atlas.preview(rel);
    if (showing !== rel) return;
    if (result.error) showing = '';
    $('previewName').textContent = result.error ? '' : rel;
    $('preview').textContent = result.error ? '' : result.text;
    $('preview').hidden = Boolean(result.error);
  }

  function refresh() {
    if (panel.hidden) return;
    fill($('tree'), '');
    if (showing) show(showing);
  }

  // A different folder or chat: forget what was open.
  function reset() {
    opened.clear();
    showing = '';
    $('preview').hidden = true;
    $('previewName').textContent = '';
    refresh();
  }

  // ── Terminal (view only) ────────────────────────────────────────
  const clean = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r(?!\n)/g, '\n');

  function shellStart({ id, command, cwd }) {
    const block = el('div', undefined, 'run');
    const output = el('pre');
    const status = el('div', 'running…', 'status');
    block.append(el('div', `${cwd}>`, 'cwd'), el('div', command, 'command'), output, status);
    $('terminal').append(block);
    while ($('terminal').children.length > 30) $('terminal').firstChild.remove();
    runs.set(id, { output, status });
    if (panel.hidden) open(true);
    tab('terminal');
    block.scrollIntoView({ block: 'end' });
  }
  function shellOutput({ id, chunk }) {
    const run = runs.get(id);
    if (!run) return;
    run.output.append(clean(chunk));
    run.status.scrollIntoView({ block: 'nearest' });
  }
  function shellEnd({ id, status }) {
    const run = runs.get(id);
    if (run) run.status.textContent = status;
    runs.delete(id);
  }

  // ── Plan ────────────────────────────────────────────────────────
  const MARK = { todo: '○', doing: '◐', done: '●' };
  function plan(steps) {
    $('planList').replaceChildren(
      ...(steps.length
        ? steps.map((s) => el('li', `${MARK[s.status] ?? '○'}  ${s.step}`, s.status))
        : [el('li', 'No plan yet. Atlas makes one for longer tasks.', 'empty')])
    );
  }
  plan([]);

  for (const b of panel.querySelectorAll('[data-tab]')) b.addEventListener('click', () => tab(b.dataset.tab));
  $('panelButton').addEventListener('click', () => open(panel.hidden));
  $('refresh').addEventListener('click', refresh);
  $('openWorkspace').addEventListener('click', () => window.atlas.openWorkspace());

  return { refresh, reset, shellStart, shellOutput, shellEnd, plan };
})();
