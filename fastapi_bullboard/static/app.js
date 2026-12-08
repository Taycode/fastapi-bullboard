/* fastapi-bullboard dashboard.
   No build step, no dependencies. The URL holds the view state:
     /                         overview of all queues
     /queue/:name?status=&page= one queue's jobs
     /queue/:name/:jobId        the same, with a job's details open */
'use strict';

const BASE = window.BULLBOARD_BASE || '';
const PAGE_SIZE = 25;

const STATUSES = [
  { key: 'waiting', label: 'Waiting', count: 'waiting' },
  { key: 'active', label: 'Active', count: 'active' },
  { key: 'delayed', label: 'Delayed', count: 'delayed' },
  { key: 'failed', label: 'Failed', count: 'failed' },
  { key: 'completed', label: 'Completed', count: 'completed' },
  { key: 'paused', label: 'Paused', count: 'paused', optional: true },
  { key: 'waiting-children', label: 'Waiting for children', count: 'waiting_children', optional: true },
];
const statusDef = (key) => STATUSES.find((s) => s.key === key) || STATUSES[0];

const state = {
  queues: [],          // QueueInfo[] from /api/queues, counts refreshed by SSE
  route: { view: 'overview' },
  jobs: [],
  jobsKey: '',         // queue|status|page the current job list belongs to
  jobsLoading: false,
  job: null,           // open job detail
  logs: [],
  jobLoading: false,
  cursor: -1,          // keyboard-highlighted row
  filter: '',
};

// ── HTML templating: values are escaped unless wrapped in raw() ─────────
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function part(v) {
  if (v == null || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(part).join('');
  return esc(v);
}
function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += part(v) + strings[i + 1]; });
  return raw(out);
}
/** Replace an element's content only when it changed, so live updates don't steal focus. */
function patch(el, content) {
  if (!el) return;
  const s = part(content);
  if (el._html !== s) { el.innerHTML = s; el._html = s; }
  tickTimes(el);
}

// ── Formatting ──────────────────────────────────────────────────────────
const nf = new Intl.NumberFormat();
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const dtf = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const tf = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const n = (x) => nf.format(x || 0);

function relative(ms) {
  const diff = (ms - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return diff < 0 ? 'just now' : 'in a few seconds';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}
function duration(ms) {
  if (ms == null || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
  return `${Math.floor(ms / 3600000)} h ${Math.round((ms % 3600000) / 60000)} min`;
}
/** <time> whose text is kept current by tickTimes(). */
const ago = (ms) => (ms ? html`<time data-ts="${ms}" datetime="${new Date(ms).toISOString()}" title="${dtf.format(ms)}"></time>` : html`<span class="faint">—</span>`);
function tickTimes(root = document) {
  root.querySelectorAll('time[data-ts]').forEach((t) => { t.textContent = relative(+t.dataset.ts); });
}
setInterval(() => tickTimes(), 15000);

function jsonHtml(value) {
  const s = esc(JSON.stringify(value, null, 2) ?? 'undefined');
  return raw(s.replace(
    /(&quot;(?:\\&quot;|\\.|[^&\\]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    (m, str, colon, kw) => {
      if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
      if (kw) return `<span class="j-kw">${m}</span>`;
      return `<span class="j-num">${m}</span>`;
    },
  ));
}
const preview = (data) => { const s = JSON.stringify(data); return s === '{}' ? '' : s; };

// ── API ─────────────────────────────────────────────────────────────────
async function api(path, opts = {}) {
  const res = await fetch(`${BASE}/api${path}`, { headers: { Accept: 'application/json' }, ...opts });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const body = await res.json(); if (body.detail) msg = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail); } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return res.json();
}
const post = (path) => api(path, { method: 'POST' });
const q = (name) => encodeURIComponent(name);

// ── Routing ─────────────────────────────────────────────────────────────
function parseRoute() {
  const path = location.pathname.slice(BASE.length) || '/';
  const m = path.match(/^\/queue\/([^/]+)(?:\/([^/]+))?\/?$/);
  if (!m) return { view: 'overview' };
  const params = new URLSearchParams(location.search);
  return {
    view: 'queue',
    queue: decodeURIComponent(m[1]),
    jobId: m[2] ? decodeURIComponent(m[2]) : null,
    status: params.get('status'),
    page: Math.max(1, parseInt(params.get('page'), 10) || 1),
  };
}
function queueUrl(name, { status, page, jobId } = {}) {
  let url = `${BASE}/queue/${q(name)}`;
  if (jobId != null) url += `/${q(jobId)}`;
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (page && page > 1) params.set('page', page);
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}
function navigate(url, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  route();
}
window.addEventListener('popstate', route);

// Same-origin links inside the board navigate without a reload; modified clicks still open tabs.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE + '/') && url.pathname !== BASE) return;
  e.preventDefault();
  navigate(url.pathname + url.search);
});

// ── Data loading ────────────────────────────────────────────────────────
const findQueue = (name) => state.queues.find((x) => x.name === name);

async function loadQueues() {
  try {
    state.queues = await api('/queues');
    setConnection(true);
  } catch (err) {
    setConnection(false, err.message);
  }
}

async function loadJobs({ quiet = false } = {}) {
  const r = state.route;
  const key = `${r.queue}|${r.status}|${r.page}`;
  if (!quiet) { state.jobsLoading = true; state.jobsKey = key; state.jobs = []; renderMain(); }
  try {
    const page = await api(`/queues/${q(r.queue)}?status=${encodeURIComponent(r.status)}&page=${r.page}&page_size=${PAGE_SIZE}`);
    if (key !== `${state.route.queue}|${state.route.status}|${state.route.page}`) return; // navigated away
    state.jobs = page.jobs;
    state.jobsKey = key;
    const idx = state.queues.findIndex((x) => x.name === page.queue.name);
    if (idx >= 0) state.queues[idx] = page.queue;
  } catch (err) {
    if (!quiet) toast(err.message, true);
  } finally {
    state.jobsLoading = false;
    renderMain();
  }
}

async function loadJob({ quiet = false } = {}) {
  const { queue, jobId } = state.route;
  if (!quiet) { state.jobLoading = true; state.job = null; state.logs = []; renderMain(); }
  try {
    const [job, logs] = await Promise.all([
      api(`/queues/${q(queue)}/${q(jobId)}`),
      api(`/queues/${q(queue)}/${q(jobId)}/logs`).catch(() => ({ logs: [] })),
    ]);
    if (jobId !== state.route.jobId) return;
    state.job = job;
    state.logs = logs.logs || [];
  } catch (err) {
    if (jobId !== state.route.jobId) return;
    state.job = { missing: true, id: jobId, error: err.message };
  } finally {
    state.jobLoading = false;
    renderMain();
  }
}

/** Called on every URL change. */
async function route() {
  const prev = state.route;
  const r = parseRoute();
  if (r.view === 'queue') {
    const info = findQueue(r.queue);
    if (!r.status) {
      // Land on what needs attention: failed jobs if there are any.
      r.status = info && info.counts.failed > 0 ? 'failed' : 'waiting';
      history.replaceState(null, '', queueUrl(r.queue, { status: r.status, page: r.page, jobId: r.jobId }));
    }
  }
  state.route = r;
  const listChanged = r.view === 'queue' && (prev.view !== 'queue' || prev.queue !== r.queue || prev.status !== r.status || prev.page !== r.page);
  const jobChanged = r.view === 'queue' && r.jobId && r.jobId !== prev.jobId;
  if (listChanged) state.cursor = -1;
  if (!r.jobId) state.job = null;
  renderAll();
  if (r.view === 'queue' && !findQueue(r.queue)) return; // "no such queue" is already shown
  if (listChanged) loadJobs();
  if (jobChanged) loadJob();
}

// ── Live updates ────────────────────────────────────────────────────────
let lastCountsKey = '';
function startEvents() {
  const source = new EventSource(`${BASE}/api/events`);
  source.onmessage = (e) => {
    setConnection(true);
    const counts = JSON.parse(e.data);
    state.queues.forEach((info) => { if (counts[info.name]) info.counts = counts[info.name]; });
    renderRail();
    if (state.route.view === 'overview') renderMain();
    else renderQueueChrome();
    // Reload the visible list when its queue's counts moved.
    if (state.route.view === 'queue') {
      const info = findQueue(state.route.queue);
      const key = info ? JSON.stringify(info.counts) : '';
      if (key !== lastCountsKey) {
        const first = lastCountsKey === '';
        lastCountsKey = key;
        if (!first && !state.jobsLoading) {
          loadJobs({ quiet: true });
          if (state.route.jobId) loadJob({ quiet: true });
        }
      }
    }
  };
  source.addEventListener('error', () => setConnection(false));
}
// Workers and paused state aren't in the event stream; refresh them now and then.
setInterval(async () => { await loadQueues(); renderRail(); if (state.route.view === 'overview') renderMain(); else renderQueueChrome(); }, 10000);

function setConnection(ok, message) {
  const dot = document.getElementById('conn-dot');
  dot.className = 'conn-dot ' + (ok ? 'ok' : 'down');
  if (!ok) document.getElementById('redis-label').textContent = 'Disconnected';
  else if (state.redis) document.getElementById('redis-label').textContent = `Redis ${state.redis.version}`;
  document.getElementById('redis-btn').title = ok ? 'Connected to Redis' : `Can't reach the server${message ? `: ${message}` : ''}`;
}

// ── Rendering: rail ─────────────────────────────────────────────────────
function renderRail() {
  const filter = state.filter.toLowerCase();
  const list = state.queues.filter((x) => !filter || x.display_name.toLowerCase().includes(filter) || x.name.toLowerCase().includes(filter));
  const current = state.route.view === 'queue' ? state.route.queue : null;
  document.getElementById('rail-overview').toggleAttribute('aria-current', state.route.view === 'overview');
  if (state.route.view === 'overview') document.getElementById('rail-overview').setAttribute('aria-current', 'page');
  patch(document.getElementById('queue-list'), list.length ? list.map((x) => html`
    <li><a href="${queueUrl(x.name)}" ${raw(x.name === current ? 'aria-current="page"' : '')}>
      <span class="q-name">${x.display_name}</span>
      <span class="q-meta">
        ${x.is_paused ? html`<span class="tag tag-paused">Paused</span>` : ''}
        ${x.counts.failed ? html`<span class="q-failed" title="${n(x.counts.failed)} failed">${n(x.counts.failed)}</span>` : ''}
      </span>
    </a></li>`) : html`<li class="rail-empty">${state.queues.length ? 'No queues match.' : 'No queues registered.'}</li>`);
}

// ── Rendering: overview ─────────────────────────────────────────────────
const DIST = ['active', 'waiting', 'delayed', 'failed', 'completed'];
function distBar(counts) {
  const total = DIST.reduce((sum, k) => sum + (counts[k] || 0), 0);
  if (!total) return html`<div class="dist" title="No jobs"></div>`;
  const title = DIST.filter((k) => counts[k]).map((k) => `${statusDef(k).label} ${n(counts[k])}`).join(', ');
  return html`<div class="dist" title="${title}">${DIST.filter((k) => counts[k]).map((k) => html`<span class="s-${k}" style="flex:${counts[k]}"></span>`)}</div>`;
}

function renderOverview() {
  const qs = state.queues;
  const failing = qs.filter((x) => x.counts.failed > 0);
  const totalFailed = failing.reduce((s, x) => s + x.counts.failed, 0);
  const summary = !qs.length ? 'No queues registered yet.'
    : totalFailed ? `${n(totalFailed)} failed ${totalFailed === 1 ? 'job' : 'jobs'} in ${failing.length} of ${qs.length} queues.`
      : `${qs.length} ${qs.length === 1 ? 'queue' : 'queues'}, nothing failed.`;
  const cell = (v, cls = '') => html`<td class="num ${cls} ${v ? '' : 'zero'}">${n(v)}</td>`;
  return html`
    <div class="page">
      <header class="page-head"><div><h1>Overview</h1><p class="sub">${summary}</p></div></header>
      ${qs.length ? html`
      <div class="table-wrap">
        <table class="grid overview">
          <colgroup><col style="width:30%"><col style="width:9%"><col style="width:9%"><col style="width:8%"><col style="width:8%"><col style="width:8%"><col style="width:10%"><col class="col-optional"></colgroup>
          <thead><tr>
            <th>Queue</th><th class="num">Workers</th><th class="num">Waiting</th><th class="num">Active</th>
            <th class="num">Delayed</th><th class="num">Failed</th><th class="num">Completed</th><th class="col-optional">Jobs by status</th>
          </tr></thead>
          <tbody>${qs.map((x) => html`
            <tr data-href="${queueUrl(x.name)}">
              <td><div class="q-cell">
                <a class="name" href="${queueUrl(x.name)}">${x.display_name}</a>
                ${x.is_paused ? html`<span class="tag tag-paused">Paused</span>` : ''}
                ${x.read_only ? html`<span class="tag">Read-only</span>` : ''}
                ${x.description ? html`<span class="desc">${x.description}</span>` : ''}
              </div></td>
              <td class="num ${!x.workers && x.counts.waiting ? 'warn' : x.workers ? '' : 'zero'}" title="${!x.workers && x.counts.waiting ? 'Jobs are waiting but no worker is connected' : ''}">${n(x.workers)}</td>
              ${cell(x.counts.waiting)}${cell(x.counts.active)}${cell(x.counts.delayed)}
              ${cell(x.counts.failed, x.counts.failed ? 'hot' : '')}${cell(x.counts.completed)}
              <td class="col-optional">${distBar(x.counts)}</td>
            </tr>`)}
          </tbody>
        </table>
      </div>` : html`<div class="table-wrap empty"><strong>No queues registered</strong>Pass <span class="mono">BullMQAdapter(Queue(...))</span> to <span class="mono">BullBoard(queues=[...])</span>.</div>`}
    </div>`;
}

// ── Rendering: queue view ───────────────────────────────────────────────
function columnsFor(status) {
  const id = { label: 'ID', width: '72px', cell: (j) => html`<td class="id">${j.id}</td>` };
  const name = { label: 'Name', width: '22%', cell: (j) => html`<td class="name"><a href="${jobUrl(j.id)}">${j.name}</a></td>` };
  const attempts = { label: 'Attempts', width: '80px', num: true, cell: (j) => html`<td class="num ${j.attempts_made ? '' : 'zero'}">${n(j.attempts_made)}</td>` };
  const created = { label: 'Added', width: '120px', cell: (j) => html`<td>${ago(j.timestamp)}</td>` };
  const data = { label: 'Data', wideOnly: true, cell: (j) => html`<td class="preview">${preview(j.data)}</td>` };
  switch (status) {
    case 'failed': return [id, name, { label: 'Error', cell: (j) => html`<td class="err" title="${j.failed_reason || ''}">${j.failed_reason || ''}</td>` }, attempts, { label: 'Failed', width: '120px', cell: (j) => html`<td>${ago(j.finished_on)}</td>` }];
    case 'completed': return [id, name, data, { label: 'Took', width: '100px', num: true, cell: (j) => html`<td class="num mono">${duration(j.finished_on - j.processed_on)}</td>` }, { label: 'Finished', width: '120px', cell: (j) => html`<td>${ago(j.finished_on)}</td>` }];
    case 'active': return [id, name, { label: 'Progress', width: '180px', cell: (j) => html`<td>${progressBar(j.progress)}</td>` }, data, attempts, { label: 'Started', width: '120px', cell: (j) => html`<td>${ago(j.processed_on)}</td>` }];
    case 'delayed': return [id, name, data, attempts, { label: 'Runs', width: '120px', cell: (j) => html`<td>${ago(j.timestamp + (j.delay || j.opts.delay || 0))}</td>` }];
    default: return [id, name, data, attempts, created];
  }
}
function progressBar(p) {
  const pct = typeof p === 'number' ? Math.max(0, Math.min(100, p)) : 0;
  return html`<div class="progress"><div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div><span class="mono muted">${typeof p === 'number' ? `${pct}%` : ''}</span></div>`;
}
const jobUrl = (id) => queueUrl(state.route.queue, { status: state.route.status, page: state.route.page, jobId: id });

function queueHeader(info) {
  const ro = info.read_only;
  const c = info.counts;
  return html`
    <header class="page-head">
      <div>
        <h1>${info.display_name}
          ${info.is_paused ? html`<span class="tag tag-paused">Paused</span>` : ''}
          ${ro ? html`<span class="tag">Read-only</span>` : ''}
        </h1>
        ${info.description ? html`<p class="sub">${info.description}</p>` : ''}
      </div>
      <div class="head-actions">
        <span class="workers ${info.workers ? '' : 'none'}" title="${info.workers ? '' : 'No worker is processing this queue'}">${info.workers ? `${n(info.workers)} ${info.workers === 1 ? 'worker' : 'workers'}` : 'No workers'}</span>
        ${ro ? '' : html`
          ${info.is_paused
            ? html`<button class="btn btn-primary" data-action="resume">Resume</button>`
            : html`<button class="btn" data-action="pause">Pause</button>`}
          <details class="menu">
            <summary class="btn" aria-label="More queue actions">More</summary>
            <div class="menu-items">
              <button data-action="empty" ${raw(c.waiting + c.delayed ? '' : 'disabled')}>Empty queue<small>Delete ${n(c.waiting + c.delayed)} waiting and delayed jobs</small></button>
            </div>
          </details>`}
      </div>
    </header>`;
}

function statusFilter(info) {
  const r = state.route;
  return STATUSES.filter((s) => !s.optional || info.counts[s.count] || s.key === r.status).map((s) => {
    const v = info.counts[s.count] || 0;
    return html`<a href="${queueUrl(info.name, { status: s.key })}" ${raw(s.key === r.status ? 'aria-current="page"' : '')}>
      <span class="dot s-${s.key}"></span>${s.label}
      <span class="count ${s.key === 'failed' && v ? 'hot' : ''}">${n(v)}</span></a>`;
  });
}

function listBar(info) {
  const r = state.route;
  const total = info.counts[statusDef(r.status).count] || 0;
  const from = total ? (r.page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(r.page * PAGE_SIZE, total);
  const tools = [];
  if (!info.read_only && r.status === 'failed' && total) {
    tools.push(html`<button class="btn" data-action="retry-all">Retry all</button>`);
  }
  if (!info.read_only && (r.status === 'failed' || r.status === 'completed') && total) {
    tools.push(html`<button class="btn btn-danger" data-action="clean">Delete all ${r.status}</button>`);
  }
  return html`
    <span class="range">${total ? `${n(from)}–${n(to)} of ${n(total)} ${statusDef(r.status).label.toLowerCase()}` : ''}</span>
    <span class="tools">${tools}</span>`;
}

function jobTable(info) {
  const r = state.route;
  const def = statusDef(r.status);
  if (state.jobsLoading && !state.jobs.length) return html`<div class="table-wrap skeleton">Loading jobs…</div>`;
  if (!state.jobs.length) {
    const msg = {
      failed: ['No failed jobs', 'Jobs that throw end up here, with their error.'],
      active: ['Nothing running right now', info.workers ? 'Workers pick up waiting jobs automatically.' : 'No worker is connected to this queue.'],
      waiting: ['No waiting jobs', 'New jobs show up here until a worker takes them.'],
      delayed: ['No delayed jobs', 'Jobs added with a delay wait here until it runs out.'],
      completed: ['No completed jobs', 'Finished jobs show up here unless they are removed on completion.'],
    }[r.status] || [`No ${def.label.toLowerCase()} jobs`, ''];
    return html`<div class="table-wrap empty"><strong>${msg[0]}</strong>${msg[1]}</div>`;
  }
  const cols = columnsFor(r.status);
  return html`
    <div class="table-wrap">
      <table class="grid jobs" aria-label="${def.label} jobs">
        <colgroup>${cols.map((c) => html`<col class="${c.wideOnly ? 'col-wide-only' : ''}" style="${c.width ? `width:${c.width}` : ''}">`)}</colgroup>
        <thead><tr>${cols.map((c) => html`<th class="${c.num ? 'num' : ''} ${c.wideOnly ? 'col-wide-only' : ''}">${c.label}</th>`)}</tr></thead>
        <tbody>${state.jobs.map((j, i) => html`
          <tr data-job="${j.id}" class="${i === state.cursor ? 'cursor' : ''}" aria-selected="${String(j.id) === String(r.jobId)}">
            ${cols.map((c) => (c.wideOnly ? raw(String(c.cell(j)).replace('<td class="', '<td class="col-wide-only ')) : c.cell(j)))}
          </tr>`)}
        </tbody>
      </table>
    </div>`;
}

function pager(info) {
  const r = state.route;
  const total = info.counts[statusDef(r.status).count] || 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages <= 1) return '';
  const link = (p, label, disabled) => html`<a class="btn ${disabled ? 'is-disabled' : ''}" href="${queueUrl(info.name, { status: r.status, page: p })}" ${raw(disabled ? 'aria-disabled="true" tabindex="-1"' : '')}>${label}</a>`;
  return html`${link(r.page - 1, 'Previous', r.page <= 1)}<span class="muted">Page ${r.page} of ${pages}</span>${link(r.page + 1, 'Next', r.page >= pages)}`;
}

// ── Rendering: job detail ───────────────────────────────────────────────
function jobDetail(info) {
  const r = state.route;
  const close = queueUrl(r.queue, { status: r.status, page: r.page });
  if (state.jobLoading || !state.job) return html`<div class="skeleton">Loading job…</div>`;
  const j = state.job;
  if (j.missing) {
    return html`<div class="detail-head"><div><p class="detail-title">Job <span class="mono">#${j.id}</span></p></div><a class="btn" href="${close}">Close</a></div>
      <div class="empty"><strong>This job no longer exists</strong>It may have been removed or cleaned.</div>`;
  }
  const finished = j.status === 'failed' || j.status === 'completed';
  const steps = [
    { label: 'Added', at: j.timestamp, done: true },
    { label: 'Started', at: j.processed_on, done: !!j.processed_on, delta: j.processed_on ? j.processed_on - j.timestamp : null },
    { label: finished ? statusDef(j.status).label : 'Finished', at: j.finished_on, done: !!j.finished_on, delta: j.finished_on && j.processed_on ? j.finished_on - j.processed_on : null, cls: finished ? `is-${j.status}` : '' },
  ];
  const maxAttempts = j.opts && j.opts.attempts;
  const canRetry = !info.read_only && j.status === 'failed';
  return html`
    <header class="detail-head">
      <div>
        <h2 class="detail-title">${j.name}<span class="mono">#${j.id}</span></h2>
        <div class="detail-sub">
          <span class="status s-${j.status}"><span class="dot"></span>${statusDef(j.status).label}</span>
          ${j.attempts_made ? html`<span>Attempt ${n(j.attempts_made)}${maxAttempts ? ` of ${n(maxAttempts)}` : ''}</span>` : ''}
        </div>
      </div>
      <div class="head-actions">
        ${canRetry ? html`<button class="btn btn-primary" data-action="retry" data-id="${j.id}">Retry</button>` : ''}
        <a class="btn" href="${close}" aria-label="Close job details" title="Close (Esc)">Close</a>
      </div>
    </header>
    <div class="detail-body">
      <section class="detail-section">
        <ol class="timeline">${steps.map((s) => html`
          <li class="${s.done ? 'done' : ''} ${s.cls || ''}">
            <div class="t-label">${s.label}</div>
            <div class="t-time">${s.at ? html`<span title="${dtf.format(s.at)}">${tf.format(s.at)}</span>` : html`<span class="faint">Not yet</span>`}</div>
            ${s.delta != null ? html`<div class="t-delta">+${duration(s.delta)}</div>` : ''}
          </li>`)}
        </ol>
      </section>
      ${j.status === 'failed' || j.failed_reason ? html`
      <section class="detail-section">
        <h2>Error</h2>
        <div class="error-block">
          <p class="error-msg">${j.failed_reason || 'No error message recorded.'}</p>
          ${j.stacktrace && j.stacktrace.length ? html`<details><summary>Stack trace${j.stacktrace.length > 1 ? ` (${j.stacktrace.length} attempts, latest first)` : ''}</summary><pre class="mono">${[...j.stacktrace].reverse().join('\n\n')}</pre></details>` : ''}
        </div>
      </section>` : ''}
      ${j.status === 'active' ? html`<section class="detail-section"><h2>Progress</h2>${progressBar(j.progress)}</section>` : ''}
      ${j.status === 'completed' && j.returnvalue != null ? html`
      <section class="detail-section"><h2>Result <button class="link-btn" data-copy="returnvalue">Copy</button></h2><pre class="code">${jsonHtml(j.returnvalue)}</pre></section>` : ''}
      <section class="detail-section"><h2>Data <button class="link-btn" data-copy="data">Copy</button></h2><pre class="code">${jsonHtml(j.data)}</pre></section>
      <section class="detail-section"><h2>Logs</h2>${state.logs.length ? html`<ol class="logs">${state.logs.map((l) => html`<li>${l}</li>`)}</ol>` : html`<p class="faint" style="margin:0">No log lines. Workers add them with <span class="mono">job.log(...)</span>.</p>`}</section>
      <section class="detail-section"><h2>Options</h2>${optionsList(j.opts)}</section>
    </div>`;
}
function optionsList(opts) {
  const entries = Object.entries(opts || {}).filter(([, v]) => v !== null && v !== undefined);
  if (!entries.length) return html`<p class="faint" style="margin:0">Defaults.</p>`;
  return html`<dl class="kv">${entries.map(([k, v]) => html`<dt>${k}</dt><dd>${typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>`)}</dl>`;
}

// ── Rendering: assembly ─────────────────────────────────────────────────
function renderMain() {
  const main = document.getElementById('main');
  const r = state.route;
  if (r.view === 'overview') {
    document.title = document.querySelector('.brand span').textContent;
    main.dataset.view = 'overview';
    patch(main, renderOverview());
    return;
  }
  const info = findQueue(r.queue);
  if (!info) {
    main.dataset.view = 'missing';
    patch(main, state.queues.length
      ? html`<div class="page"><div class="table-wrap empty"><strong>No queue called “${r.queue}”</strong><a href="${BASE}/">Back to the overview</a></div></div>`
      : html`<div class="page skeleton">Loading…</div>`);
    return;
  }
  if (main.dataset.view !== 'queue') {
    main.dataset.view = 'queue';
    main._html = null;
    main.innerHTML = `<div class="queue-view" id="queue-view">
      <section class="list-pane"><div class="page">
        <div id="q-head"></div><nav class="status-filter" id="q-filter" aria-label="Job status"></nav>
        <div class="list-bar" id="q-bar"></div><div id="q-table"></div><div class="pager" id="q-pager"></div>
      </div></section>
      <aside class="detail-pane" id="q-detail" aria-label="Job details"></aside></div>`;
  }
  document.getElementById('queue-view').classList.toggle('has-detail', !!r.jobId);
  renderQueueChrome();
  patch(document.getElementById('q-table'), jobTable(info));
  patch(document.getElementById('q-detail'), r.jobId ? jobDetail(info) : '');
}
function renderQueueChrome() {
  const info = state.route.view === 'queue' && findQueue(state.route.queue);
  if (!info || !document.getElementById('q-head')) return;
  document.title = `${info.display_name} · ${document.querySelector('.brand span').textContent}`;
  patch(document.getElementById('q-head'), queueHeader(info));
  patch(document.getElementById('q-filter'), statusFilter(info));
  patch(document.getElementById('q-bar'), listBar(info));
  patch(document.getElementById('q-pager'), pager(info));
}
function renderAll() { renderRail(); renderMain(); }

// ── Actions ─────────────────────────────────────────────────────────────
function toast(message, isError = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = message;
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.remove(), isError ? 6000 : 3500);
}

function confirmAction({ title, body, confirm, danger }) {
  const dialog = document.getElementById('confirm-dialog');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-body').textContent = body;
  const ok = document.getElementById('confirm-ok');
  ok.textContent = confirm;
  ok.className = 'btn ' + (danger ? 'btn-danger-solid' : 'btn-primary');
  dialog.returnValue = '';
  dialog.showModal();
  ok.focus();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }));
}

async function runAction(button, pendingLabel, fn) {
  const label = button && button.innerHTML;
  if (button) { button.disabled = true; button.textContent = pendingLabel; }
  try {
    const res = await fn();
    if (res && res.message) toast(res.message);
  } catch (err) {
    toast(err.message, true);
  } finally {
    if (button && button.isConnected) { button.disabled = false; button.innerHTML = label; }
    await loadQueues();
    renderAll();
    if (state.route.view === 'queue') { await loadJobs({ quiet: true }); if (state.route.jobId) loadJob({ quiet: true }); }
  }
}

document.addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy && state.job) {
    await navigator.clipboard.writeText(JSON.stringify(state.job[copy.dataset.copy], null, 2));
    toast('Copied to clipboard');
    return;
  }
  const btn = e.target.closest('[data-action]');
  if (btn) { handleAction(btn); return; }
  // Whole table rows are clickable; the name cell holds the real link.
  const row = e.target.closest('tr[data-job], tr[data-href]');
  if (row && !e.target.closest('a')) {
    navigate(row.dataset.href || jobUrl(row.dataset.job));
  }
});

async function handleAction(btn) {
  const r = state.route;
  const info = findQueue(r.queue);
  if (!info) return;
  const base = `/queues/${q(info.name)}`;
  btn.closest('details')?.removeAttribute('open');
  switch (btn.dataset.action) {
    case 'pause': return runAction(btn, 'Pausing…', () => post(`${base}/pause`));
    case 'resume': return runAction(btn, 'Resuming…', () => post(`${base}/resume`));
    case 'retry': return runAction(btn, 'Retrying…', () => post(`${base}/${q(btn.dataset.id)}/retry`));
    case 'retry-all': {
      const count = info.counts.failed;
      if (!(await confirmAction({ title: `Retry ${n(count)} failed ${count === 1 ? 'job' : 'jobs'}?`, body: `They move back to waiting in ${info.display_name} and run again.`, confirm: 'Retry all' }))) return;
      return runAction(btn, 'Retrying…', () => post(`${base}/retry-all`));
    }
    case 'clean': {
      const status = r.status;
      const count = info.counts[status];
      if (!(await confirmAction({ title: `Delete ${n(count)} ${status} ${count === 1 ? 'job' : 'jobs'}?`, body: 'Their data, results and logs are removed from Redis. This can’t be undone.', confirm: 'Delete', danger: true }))) return;
      return runAction(btn, 'Deleting…', () => post(`${base}/clean/${status}?limit=${Math.max(count, 1)}`));
    }
    case 'empty': {
      const count = info.counts.waiting + info.counts.delayed;
      if (!(await confirmAction({ title: `Empty ${info.display_name}?`, body: `Deletes ${n(count)} waiting and delayed ${count === 1 ? 'job' : 'jobs'}. Active, completed and failed jobs stay. This can’t be undone.`, confirm: 'Empty queue', danger: true }))) return;
      return runAction(null, '', () => post(`${base}/empty`));
    }
  }
}

// ── Keyboard ────────────────────────────────────────────────────────────
//  /  filter queues     j/k or ↓/↑  move through jobs     Enter  open
//  Esc  close details   r  retry the open failed job
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  const typing = e.target.closest('input, textarea, select, [contenteditable]');
  if (typing) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  const r = state.route;
  if (e.key === '/') { e.preventDefault(); document.getElementById('queue-filter').focus(); return; }
  if (r.view !== 'queue') return;
  const rows = state.jobs;
  if (e.key === 'Escape' && r.jobId) { navigate(queueUrl(r.queue, { status: r.status, page: r.page })); return; }
  if (['j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key) && rows.length) {
    e.preventDefault();
    const step = (e.key === 'j' || e.key === 'ArrowDown') ? 1 : -1;
    // Start from the open job if there is one; with nothing selected, the first press lands on row 1.
    let i = state.cursor >= 0 ? state.cursor : rows.findIndex((j) => String(j.id) === String(r.jobId));
    i = i < 0 ? 0 : i + step;
    state.cursor = Math.max(0, Math.min(rows.length - 1, i));
    if (r.jobId) navigate(jobUrl(rows[state.cursor].id), { replace: true });
    else renderMain();
    document.querySelector(`tr[data-job="${CSS.escape(String(rows[state.cursor].id))}"]`)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  if (e.key === 'Enter' && state.cursor >= 0 && rows[state.cursor]) { navigate(jobUrl(rows[state.cursor].id)); return; }
  if (e.key === 'r' && state.job && state.job.status === 'failed') {
    document.querySelector('[data-action="retry"]')?.click();
  }
});

// ── Misc UI ─────────────────────────────────────────────────────────────
document.getElementById('queue-filter').addEventListener('input', (e) => { state.filter = e.target.value; renderRail(); });

document.getElementById('theme-btn').addEventListener('click', () => {
  const root = document.documentElement;
  const current = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  localStorage.setItem('bullboard-theme', next);
});

document.getElementById('redis-btn').addEventListener('click', async () => {
  const dl = document.getElementById('redis-stats');
  dl.innerHTML = '<dt>Loading…</dt><dd></dd>';
  document.getElementById('redis-dialog').showModal();
  try {
    const s = await api('/stats');
    state.redis = s;
    dl.innerHTML = String(html`${[
      ['Version', s.version], ['Mode', s.mode], ['Memory used', s.used_memory_human],
      ['Clients', `${n(s.connected_clients)} connected, ${n(s.blocked_clients)} blocked`],
      ['Uptime', `${n(s.uptime_days)} ${s.uptime_days === 1 ? 'day' : 'days'}`],
      ['Commands run', n(s.total_commands_processed)], ['OS', s.os],
    ].map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}`);
  } catch (err) {
    dl.innerHTML = String(html`<dt>Error</dt><dd>${err.message}</dd>`);
  }
});

// Close open "More" menus when clicking elsewhere.
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.removeAttribute('open'); });
});

// ── Boot ────────────────────────────────────────────────────────────────
(async function boot() {
  await loadQueues();
  api('/stats').then((s) => { state.redis = s; setConnection(true); }).catch(() => {});
  await route();
  startEvents();
})();
