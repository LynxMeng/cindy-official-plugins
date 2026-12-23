// Remote state never enters the local pane list, composer, recovery queues or tmux cache.
'use strict';
window.HerdrMachinePanel = function (ui) {
  const rows = new Map();
  let active = true, localOpen = true, catalogFlight, catalogVersion = 0;
  let localTime = null, localState = 'unknown';
  let selected = null, catalogOK = false, readVersion = 0;
  const element = (tag, cls) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  };
  const words = () => window.HerdrMachineStrings[ui.language()] || window.HerdrMachineStrings.en;
  const recognized = { online: 'online', offline: 'offline', timeout: 'offline', host_key: 'hostKey',
    auth_required: 'auth', incompatible: 'incompatible', unknown: 'unknown', starting: 'loading' };
  const errors = { MACHINE_AUTH_REQUIRED: 'auth_required', MACHINE_HOST_KEY: 'host_key',
    MACHINE_TIMEOUT: 'timeout', MACHINE_OFFLINE: 'offline', MACHINE_INCOMPATIBLE: 'incompatible' };
  const safeError = e => /^MACHINE_[A-Z_]+$/.test(e?.machineCode || '') ? e.message : words().failed;
  const identity = m => ({ machineId: m.id, sessionId: m.session, binding: m.binding });
  const matches = (m, r) => r && r.machine === m.id && r.session === m.session && r.binding === m.binding;
  const present = m => rows.get(m.id) === m;
  const actionable = m => active && catalogOK && present(m);
  const paneIn = (m, p) => m.snapshot?.panes.some(row => row.pane_id === p.pane_id &&
    row.terminal_id === p.terminal_id && row.workspace_id === p.workspace_id);
  const root = ui.remoteRoot, heading = ui.localHeading, detail = ui.remoteDetail;
  const machineList = element('div'), warning = element('p', 'machine-note');
  root.append(warning, machineList);
  const localTitle = element('span', 'machine-title'), localStatus = element('span', 'machine-status');
  const localStamp = element('span', 'machine-meta');
  heading.append(localTitle, localStatus, localStamp);
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const describe = (key, m) => words()[key] + ' · ' + m.label + ' · ' + m.id;
  const makeButton = (fn, cls) => {
    const node = element('button', cls || 'machine-action');
    node.type = 'button';
    node.addEventListener('click', fn);
    return node;
  };
  const makeSwitch = fn => {
    const label = element('label', 'machine-switch'), box = element('input'), title = element('span');
    box.type = 'checkbox';
    box.addEventListener('change', () => fn(box.checked));
    label.append(box, title);
    return { label, box, title };
  };
  function closeRemote() {
    ++readVersion;
    selected = null;
    detail.hidden = true;
    ui.remoteOutput.textContent = '';
    ui.lockComposer(false);
  }
  function showRead(text) {
    // Never interpret ANSI escapes, HTML or terminal content as interactive markup.
    ui.remoteOutput.textContent = text;
  }
  async function readPane(m, p) {
    if (!actionable(m) || !m.open || !paneIn(m, p) || !p.terminal_id || !p.pane_id) return;
    const token = ++readVersion;
    ui.closeLocal();
    ui.lockComposer(true);
    selected = { m, p };
    detail.hidden = false;
    ui.remoteTitle.textContent = [m.label, m.session, p.label || p.title || p.pane_id].join(' · ');
    ui.remoteHint.textContent = words().readOnly;
    m.box.after(detail);
    showRead(words().loading);
    const current = () => token === readVersion && actionable(m) && paneIn(m, p);
    try {
      const r = await ui.request('machineReadPane', { ...identity(m), paneId: p.pane_id, terminalId: p.terminal_id });
      if (!current()) return;
      if (!matches(m, r) || r.pane_id !== p.pane_id || r.terminal_id !== p.terminal_id || typeof r.text !== 'string') {
        showRead(words().invalid);
        return;
      }
      showRead(r.text || ui.noOutput());
      selected.truncated = r.truncated === true;
      draw(m);
    } catch (e) {
      if (!current()) return;
      showRead(safeError(e));
      noteFailure(m, e);
    }
  }
  function noteFailure(m, e) {
    m.error = safeError(e);
    m.status = errors[e?.machineCode] || 'failed';
    // An explicitly invalidated authority is not an offline cache.
    if (['MACHINE_NOT_FOUND', 'MACHINE_BUSY', 'MACHINE_TARGET_INVALID'].includes(e?.machineCode)) {
      m.snapshot = null;
      m.time = null;
      if (selected?.m === m) closeRemote();
      catalog();
    }
    draw(m, true);
  }
  async function refreshOne(m, watchedOnly = false) {
    if (!actionable(m) || m.loading) return;
    m.loading = true;
    draw(m);
    try {
      const r = await ui.request('machineRefresh', { ...identity(m), ...(watchedOnly ? { watchedOnly: true } : {}) });
      if (!actionable(m)) return;
      if (!matches(m, r) || !Array.isArray(r.panes) || !Array.isArray(r.workspaces)) {
        m.snapshot = null;
        m.time = null;
        if (selected?.m === m) closeRemote();
        m.error = words().invalid;
        m.status = 'failed';
      } else {
        m.snapshot = r;
        m.time = Date.now();
        m.error = '';
        m.status = 'online';
        if (selected?.m === m && !paneIn(m, selected.p)) closeRemote();
      }
    } catch (e) {
      if (actionable(m)) noteFailure(m, e);
    } finally {
      m.loading = false;
      if (present(m)) draw(m, true);
    }
  }
  async function changeWatch(m, flags) {
    if (!actionable(m) || m.saving) return;
    m.saving = true;
    ++catalogVersion;
    draw(m);
    try {
      const w = await ui.request('machineWatchSet', { ...identity(m), ...flags });
      if (!present(m)) return;
      if (typeof w?.enabled !== 'boolean') throw new Error();
      m.watch = w;
      m.error = '';
    } catch (e) {
      if (present(m)) noteFailure(m, e);
    } finally {
      ++catalogVersion;
      m.saving = false;
      if (present(m)) draw(m);
    }
  }
  function create(p) {
    const m = { ...p, snapshot: null, time: null, error: '', open: false, loading: false,
      saving: false, watch: p.watch || {}, box: element('section', 'machine') };
    const title = m.title = element('span', 'machine-title'), state = m.state = element('span', 'machine-status');
    const summary = m.summary = makeButton(() => {
      if (!present(m)) return;
      m.open = !m.open;
      if (!m.open && selected?.m === m) closeRemote();
      draw(m, true);
      // Expanding or changing tabs never grants SSH access or starts a watch.
    }, 'machine-heading');
    summary.append(title, state);
    const info = m.info = element('div', 'machine-content');
    const meta = m.meta = element('p', 'machine-meta');
    const controls = element('div', 'machine-controls');
    m.refresh = makeButton(() => refreshOne(m));
    m.notifications = makeSwitch(enabled => changeWatch(m, { enabled, automation: false }));
    m.automations = makeSwitch(automation => changeWatch(m, { enabled: true, automation }));
    m.diag = element('details', 'machine-diag');
    m.diagTitle = element('summary');
    m.diagBody = element('p', 'machine-meta');
    m.diag.append(m.diagTitle, m.diagBody);
    controls.append(m.refresh, m.notifications.label, m.automations.label);
    m.content = element('div');
    info.append(meta, controls, m.diag, m.content);
    m.box.append(summary, info);
    machineList.append(m.box);
    return m;
  }
  function drawContent(m) {
    m.content.textContent = '';
    if (!m.open || !m.snapshot) return;
    const byWorkspace = new Map(m.snapshot.workspaces.map(w => [w.workspace_id, { name: w.label || w.workspace_id, panes: [] }]));
    for (const p of m.snapshot.panes) {
      if (!byWorkspace.has(p.workspace_id)) byWorkspace.set(p.workspace_id, { name: p.workspace_id, panes: [] });
      byWorkspace.get(p.workspace_id).panes.push(p);
    }
    for (const w of byWorkspace.values()) {
      m.content.append(ui.group(String(w.name || '')));
      const chips = element('div', 'chips');
      for (const p of w.panes) {
        const name = String(p.label || p.title || p.agent || p.pane_id);
        const meta = p.agent ? ui.status(p.agent_status) : p.title || '';
        const chip = ui.chip({ name, meta, icon: p.agent, dotClass: ui.dot(p),
          ariaLabel: [name, m.label, m.session, meta, words().readOnly].filter(Boolean).join(' · '),
          onSelect: () => readPane(m, p) });
        chip.disabled = !catalogOK || !p.pane_id || !p.terminal_id;
        chips.append(chip);
      }
      m.content.append(chips);
    }
    if (!m.snapshot.panes.length) { const empty = element('p', 'machine-meta'); empty.textContent = words().empty; m.content.append(empty); }
  }
  function draw(m, content = false) {
    const t = words(), w = m.watch;
    const watchState = w.enabled && ['offline', 'timeout', 'auth_required', 'host_key', 'incompatible'].includes(w.state);
    const state = watchState ? w.state : (m.status || 'unknown');
    setText(m.title, m.duplicate ? m.label + ' · ' + m.id : m.label);
    m.title.title = m.label;
    m.summary.setAttribute('aria-expanded', String(m.open));
    setText(m.state, m.loading ? t.loading : t[recognized[state]] || t.failed);
    m.info.hidden = !m.open;
    const time = stamp => new Date(stamp).toLocaleString(ui.language());
    setText(m.meta, [m.session, m.time ? t.lastSuccess + ': ' + time(m.time) : t.noData,
      m.snapshot && (!catalogOK || state !== 'online') && t.stale,
      m.snapshot?.truncated && t.truncated].filter(Boolean).join(' · '));
    setText(m.refresh, t.refresh);
    m.refresh.setAttribute('aria-label', describe('refresh', m));
    m.refresh.disabled = !catalogOK || m.loading;
    function switchView(widget, key, checked) {
      setText(widget.title, t[key]);
      widget.box.setAttribute('aria-label', describe(key, m));
      widget.box.checked = checked === true;
      widget.box.disabled = !catalogOK || m.saving;
    }
    switchView(m.notifications, 'watch', w.enabled);
    switchView(m.automations, 'automation', w.automation);
    m.automations.label.hidden = !w.enabled;
    setText(m.diagTitle, t.diagnostics);
    const watching = w.enabled && (t[recognized[w.state]] || t.failed);
    setText(m.diagBody, [m.id, m.session, m.error, watching && t.watch + ': ' + watching,
      w.lastSuccessAt && t.watchSuccess + ': ' + time(w.lastSuccessAt)].filter(Boolean).join(' · '));
    if (selected?.m === m) ui.remoteHint.textContent = [t.readOnly, state !== 'online' && t.stale,
      selected.truncated && t.truncated].filter(Boolean).join(' · ');
    if (content) drawContent(m);
  }
  function layout() {
    const grouped = active && rows.size > 0;
    heading.hidden = !grouped;
    setText(localTitle, words().local);
    setText(localStatus, words()[recognized[localState]] || words().failed);
    setText(localStamp, localTime ? words().lastSuccess + ': ' + new Date(localTime).toLocaleTimeString(ui.language()) : '');
    ui.refreshButton.title = grouped ? ui.refreshLabel() + ' · ' + words().refreshWatch : ui.refreshLabel();
    heading.setAttribute('aria-expanded', String(localOpen));
    ui.localList.hidden = grouped && !localOpen;
    root.hidden = !active || (!rows.size && warning.hidden);
    root.setAttribute('aria-label', words().machines);
    ui.remoteClose.setAttribute('aria-label', ui.collapseLabel());
  }
  async function catalog() {
    if (!active || catalogFlight) return;
    catalogFlight = true;
    const version = catalogVersion;
    try {
      const r = await ui.request('machineProfiles', {});
      if (!active || version !== catalogVersion) return;
      const seen = new Set();
      if (!Array.isArray(r?.machines)) throw new Error();
      for (const p of r.machines) {
        if (!p || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(p.id) || p.id === 'local' || seen.has(p.id)
            || !p.session || !p.binding || !p.label) throw new Error();
        seen.add(p.id);
      }
      const recovering = !catalogOK;
      const labels = new Map();
      for (const p of r.machines) labels.set(p.label, (labels.get(p.label) || 0) + 1);
      catalogOK = true;
      warning.hidden = true;
      for (const p of r.machines) {
        let m = rows.get(p.id);
        if (m && (m.binding !== p.binding || m.session !== p.session)) { remove(m); m = null; }
        if (!m) { m = create(p); rows.set(p.id, m); }
        m.label = p.label;
        m.duplicate = labels.get(p.label) > 1;
        if (!m.saving) m.watch = p.watch || {};
        if (!m.error) m.status = p.status;
        draw(m, recovering);
      }
      for (const m of rows.values()) if (!seen.has(m.id)) remove(m);
    } catch {
      if (!active || version !== catalogVersion) return;
      catalogOK = false;
      closeRemote();
      warning.textContent = words().catalogFailed;
      warning.hidden = false;
      rows.forEach(m => draw(m, true));
    } finally {
      catalogFlight = false;
      layout();
    }
  }
  function remove(m) {
    if (selected?.m === m) closeRemote();
    rows.delete(m.id);
    m.box.remove();
  }
  heading.addEventListener('click', () => {
    localOpen = !localOpen;
    if (!localOpen) ui.closeLocal();
    layout();
  });
  ui.remoteClose.addEventListener('click', closeRemote);
  warning.hidden = true;
  return {
    catalog, closeRemote, isReading: () => !!selected,
    localResult(ok) {
      localState = ok ? 'online' : 'offline';
      if (ok) localTime = Date.now();
      layout();
    },
    refreshWatched() {
      catalog();
      for (const m of rows.values()) {
        if (m.watch.enabled && !['auth_required', 'host_key'].includes(m.watch.state)) refreshOne(m, true);
      }
    },
    view(herdr) {
      active = herdr;
      ++catalogVersion;
      closeRemote();
      layout();
      if (active) catalog();
    },
    localize() {
      layout();
      rows.forEach(m => draw(m, true));

    }
  };
};
