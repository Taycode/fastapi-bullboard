/* ================================================================
   fastapi-bullboard — Dashboard JS v2
   Card-based jobs, progress bars, collapsible JSON, modals
   ================================================================ */

const state = {
  queues: [],
  selectedQueue: null,
  selectedStatus: 'waiting',
  page: 1,
  pageSize: 20,
  jobs: [],
  expandedJobs: new Set(),
};

const BASE = (() => {
  const path = window.location.pathname.replace(/\/$/, '');
  return path.replace(/\/queue\/[^/]+\/[^/]+$/, '').replace(/\/queue\/[^/]+$/, '');
})();

// ── API ──────────────────────────────────────────────────────────
async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || `HTTP ${res.status}`);
  }
  return res.json();
}

// ── Formatters ───────────────────────────────────────────────────
function fmtTime(ms) {
  if (!ms) return '—';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function timeAgo(ms) {
  if (!ms) return '—';
  const diff = Date.now() - ms;
  if (diff < 1000)   return 'just now';
  if (diff < 60000)  return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ── Toast ────────────────────────────────────────────────────────
function toast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 200); }, 3000);
}

// ── Sidebar ──────────────────────────────────────────────────────
function renderSidebar(filter = '') {
  const list = document.getElementById('queue-list');
  const filtered = filter
    ? state.queues.filter(q => q.name.toLowerCase().includes(filter.toLowerCase()))
    : state.queues;

  document.getElementById('queue-count').textContent = state.queues.length;

  if (!filtered.length) {
    list.innerHTML = `<div class="loading-state"><span>${filter ? 'No matching queues' : 'No queues registered'}</span></div>`;
    return;
  }

  list.innerHTML = filtered.map(q => {
    const c = q.counts;
    const total = c.waiting + c.active + c.completed + c.failed + c.delayed + (c.paused || 0);
    const isSelected = q.name === state.selectedQueue;
    const isPaused = q.is_paused;

    // Build progress bar segments
    const bars = [];
    if (total > 0) {
      if (c.waiting)   bars.push(`<span class="bar-waiting" style="width:${(c.waiting/total)*100}%"></span>`);
      if (c.active)    bars.push(`<span class="bar-active" style="width:${(c.active/total)*100}%"></span>`);
      if (c.completed) bars.push(`<span class="bar-completed" style="width:${(c.completed/total)*100}%"></span>`);
      if (c.failed)    bars.push(`<span class="bar-failed" style="width:${(c.failed/total)*100}%"></span>`);
      if (c.delayed)   bars.push(`<span class="bar-delayed" style="width:${(c.delayed/total)*100}%"></span>`);
    }

    return `
      <div class="queue-item ${isSelected ? 'selected' : ''}" onclick="selectQueue('${q.name}')">
        <div class="qi-top">
          <span class="qi-name">${escapeHtml(q.display_name)}</span>
          <span class="qi-total">${total}</span>
        </div>
        <div class="qi-bar">${bars.join('')}</div>
        <div class="qi-meta">
          <span class="dot ${isPaused ? 'paused' : ''}"></span>
          <span>${isPaused ? 'Paused' : 'Running'}</span>
          ${q.read_only ? '<span class="qi-tag">read-only</span>' : ''}
          ${q.description ? `<span style="margin-left:auto">${escapeHtml(q.description)}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

// ── Queue header ─────────────────────────────────────────────────
function renderQueueHeader(queue) {
  document.getElementById('queue-title').textContent = queue.display_name;
  document.getElementById('queue-desc').textContent = queue.description || '';

  const pausedBadge = document.getElementById('queue-paused-badge');
  const roBadge = document.getElementById('queue-ro-badge');
  pausedBadge.style.display = queue.is_paused ? 'inline' : 'none';
  roBadge.style.display = queue.read_only ? 'inline' : 'none';

  const actions = document.getElementById('queue-header-actions');
  if (queue.read_only) {
    actions.innerHTML = '';
  } else if (queue.is_paused) {
    actions.innerHTML = `<button class="btn btn-sm" onclick="resumeQueue('${queue.name}')">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="5,3 19,12 5,21"/></svg>Resume
    </button>`;
  } else {
    actions.innerHTML = `<button class="btn btn-sm" onclick="pauseQueue('${queue.name}')">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>Pause
    </button>`;
  }
}

// ── Progress bar ─────────────────────────────────────────────────
function renderProgressBar(queue) {
  const c = queue.counts;
  const total = c.waiting + c.active + c.completed + c.failed + c.delayed + (c.paused || 0);
  const bar = document.getElementById('progress-bar');
  const legend = document.getElementById('progress-legend');

  if (total === 0) {
    bar.innerHTML = '';
    legend.innerHTML = '<span class="legend-item" style="color:var(--text-muted)">No jobs</span>';
    return;
  }

  const segments = [
    { key: 'waiting',   val: c.waiting,   label: 'Waiting' },
    { key: 'active',    val: c.active,    label: 'Active' },
    { key: 'completed', val: c.completed, label: 'Completed' },
    { key: 'failed',    val: c.failed,    label: 'Failed' },
    { key: 'delayed',   val: c.delayed,   label: 'Delayed' },
    { key: 'paused',    val: c.paused||0, label: 'Paused' },
  ].filter(s => s.val > 0);

  bar.innerHTML = segments.map(s =>
    `<span class="pb-${s.key}" style="width:${(s.val/total)*100}%" title="${s.label}: ${s.val}"></span>`
  ).join('');

  legend.innerHTML = segments.map(s =>
    `<span class="legend-item"><span class="legend-dot ${s.key}"></span>${s.label}: ${s.val}</span>`
  ).join('');
}

// ── Status tabs ──────────────────────────────────────────────────
function updateStatusTabs(queue) {
  const c = queue.counts;
  document.getElementById('tc-waiting').textContent = c.waiting;
  document.getElementById('tc-active').textContent = c.active;
  document.getElementById('tc-completed').textContent = c.completed;
  document.getElementById('tc-failed').textContent = c.failed;
  document.getElementById('tc-delayed').textContent = c.delayed;

  document.querySelectorAll('.status-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.status === state.selectedStatus);
  });
}

// ── Toolbar ──────────────────────────────────────────────────────
function renderToolbar(queue) {
  const total = queue.counts[state.selectedStatus] || 0;
  document.getElementById('toolbar-info').textContent =
    `${total} ${state.selectedStatus} job${total !== 1 ? 's' : ''}`;

  const actions = document.getElementById('toolbar-actions');
  if (queue.read_only) {
    actions.innerHTML = '';
    return;
  }

  const isFailed = state.selectedStatus === 'failed';
  actions.innerHTML = `
    ${isFailed ? `<button class="btn btn-sm" onclick="confirmAction('Retry all failed jobs?', retryAll)">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1,4 1,10 7,10"/><path d="M3.51 15a9 9 0 105.64-11.36L1 10"/></svg>Retry All
    </button>` : ''}
    <button class="btn btn-sm" onclick="confirmAction('Clean all ${state.selectedStatus} jobs?', cleanQueue)">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3,6 5,6 21,6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>Clean
    </button>
  `;
}

// ── Job cards ────────────────────────────────────────────────────
function renderJobCards() {
  const container = document.getElementById('job-cards');
  const empty = document.getElementById('jobs-empty');

  if (!state.jobs.length) {
    container.innerHTML = '';
    container.style.display = 'none';
    empty.style.display = 'flex';
    return;
  }

  container.style.display = 'flex';
  empty.style.display = 'none';

  container.innerHTML = state.jobs.map(job => {
    const expanded = state.expandedJobs.has(job.id);
    const dataStr = JSON.stringify(job.data, null, 2);
    const optsStr = job.opts && Object.keys(job.opts).length ? JSON.stringify(job.opts, null, 2) : null;
    const queue = state.queues.find(q => q.name === state.selectedQueue);
    const isReadOnly = queue?.read_only;

    return `
      <div class="job-card ${expanded ? 'expanded' : ''}" id="job-${job.id}">
        <div class="jc-header" onclick="toggleJob('${job.id}')">
          <svg class="jc-expand" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
          <span class="jc-id">#${job.id}</span>
          <span class="jc-name">${escapeHtml(job.name)}</span>
          ${job.attempts_made > 0 ? `<span class="jc-attempts">${job.attempts_made} attempt${job.attempts_made !== 1 ? 's' : ''}</span>` : ''}
          <span class="jc-time" title="${fmtTime(job.timestamp)}">${timeAgo(job.timestamp)}</span>
          <div class="jc-actions">
            ${!isReadOnly && job.status === 'failed' ? `<button class="btn-icon" title="Retry" onclick="event.stopPropagation(); retryJob('${job.id}')">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1,4 1,10 7,10"/><path d="M3.51 15a9 9 0 105.64-11.36L1 10"/></svg>
            </button>` : ''}
          </div>
        </div>
        ${expanded ? renderJobBody(job, isReadOnly) : '<div class="jc-body"></div>'}
      </div>
    `;
  }).join('');
}

function renderJobBody(job, isReadOnly) {
  const dataStr = JSON.stringify(job.data, null, 2);
  const optsStr = job.opts && Object.keys(job.opts).length ? JSON.stringify(job.opts, null, 2) : null;

  return `
    <div class="jc-body" style="display:block">
      <div class="jc-meta">
        <div class="jc-meta-item">
          <div class="jc-meta-label">Status</div>
          <div class="jc-meta-value"><span class="status-chip ${job.status}">${job.status}</span></div>
        </div>
        <div class="jc-meta-item">
          <div class="jc-meta-label">Created</div>
          <div class="jc-meta-value">${fmtTime(job.timestamp)}</div>
        </div>
        <div class="jc-meta-item">
          <div class="jc-meta-label">Processed</div>
          <div class="jc-meta-value">${fmtTime(job.processed_on)}</div>
        </div>
        <div class="jc-meta-item">
          <div class="jc-meta-label">Finished</div>
          <div class="jc-meta-value">${fmtTime(job.finished_on)}</div>
        </div>
      </div>

      <div class="jc-section">
        <div class="jc-section-title">
          Data
          <button class="copy-btn" onclick="copyToClipboard(\`${escapeHtml(dataStr.replace(/`/g, '\\`'))}\`)">Copy</button>
        </div>
        <div class="jc-json">${escapeHtml(dataStr)}</div>
      </div>

      ${optsStr ? `
      <div class="jc-section">
        <div class="jc-section-title">Options</div>
        <div class="jc-json">${escapeHtml(optsStr)}</div>
      </div>` : ''}

      ${job.failed_reason ? `
      <div class="jc-section">
        <div class="jc-section-title">Error</div>
        <div class="jc-stacktrace">${escapeHtml(job.failed_reason)}</div>
      </div>` : ''}

      ${job.stacktrace && job.stacktrace.length ? `
      <div class="jc-section">
        <div class="jc-section-title">Stacktrace</div>
        <div class="jc-stacktrace">${escapeHtml(job.stacktrace.join('\n'))}</div>
      </div>` : ''}

      ${!isReadOnly && job.status === 'failed' ? `
      <div class="jc-footer">
        <button class="btn btn-sm btn-primary" onclick="retryJob('${job.id}')">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1,4 1,10 7,10"/><path d="M3.51 15a9 9 0 105.64-11.36L1 10"/></svg>Retry Job
        </button>
      </div>` : ''}
    </div>
  `;
}

function toggleJob(jobId) {
  if (state.expandedJobs.has(jobId)) {
    state.expandedJobs.delete(jobId);
  } else {
    state.expandedJobs.add(jobId);
  }
  renderJobCards();
}

// ── Pagination ───────────────────────────────────────────────────
function renderPagination(queue) {
  const total = queue.counts[state.selectedStatus] || 0;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  document.getElementById('page-info').textContent = `Page ${state.page} of ${totalPages}`;
  document.getElementById('btn-prev').disabled = state.page <= 1;
  document.getElementById('btn-next').disabled = state.page >= totalPages;
}

// ── Confirm modal ────────────────────────────────────────────────
let pendingAction = null;

function confirmAction(message, action) {
  document.getElementById('modal-body').textContent = message;
  document.getElementById('modal-overlay').classList.add('open');
  pendingAction = action;
}

function closeModal() {
  document.getElementById('modal-overlay').classList.remove('open');
  pendingAction = null;
}

document.getElementById('modal-cancel').addEventListener('click', closeModal);
document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-confirm').addEventListener('click', async () => {
  closeModal();
  if (pendingAction) await pendingAction();
});
document.getElementById('modal-overlay').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) closeModal();
});

// ── Redis info modal ─────────────────────────────────────────────
document.getElementById('btn-redis-info').addEventListener('click', async () => {
  document.getElementById('redis-modal-overlay').classList.add('open');
  const body = document.getElementById('redis-modal-body');
  body.innerHTML = '<div class="loading-state"><div class="spinner"></div><span>Loading…</span></div>';

  try {
    const stats = await api('/api/stats');
    body.innerHTML = `
      <div class="redis-grid">
        <div class="redis-item"><div class="ri-label">Version</div><div class="ri-value">${stats.version}</div></div>
        <div class="redis-item"><div class="ri-label">Mode</div><div class="ri-value">${stats.mode}</div></div>
        <div class="redis-item"><div class="ri-label">Uptime</div><div class="ri-value">${stats.uptime_days}d</div></div>
        <div class="redis-item"><div class="ri-label">Memory</div><div class="ri-value">${stats.used_memory_human}</div></div>
        <div class="redis-item"><div class="ri-label">Clients</div><div class="ri-value">${stats.connected_clients}</div></div>
        <div class="redis-item"><div class="ri-label">Blocked</div><div class="ri-value">${stats.blocked_clients}</div></div>
        <div class="redis-item"><div class="ri-label">OS</div><div class="ri-value" style="font-size:11px">${stats.os}</div></div>
        <div class="redis-item"><div class="ri-label">Commands</div><div class="ri-value">${Number(stats.total_commands_processed).toLocaleString()}</div></div>
      </div>
    `;
  } catch (err) {
    body.innerHTML = `<p style="color:var(--failed)">Failed to load: ${err.message}</p>`;
  }
});

document.getElementById('redis-modal-close').addEventListener('click', () => {
  document.getElementById('redis-modal-overlay').classList.remove('open');
});
document.getElementById('redis-modal-overlay').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) document.getElementById('redis-modal-overlay').classList.remove('open');
});

// ── Copy to clipboard ────────────────────────────────────────────
async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard', 'success');
  } catch {
    toast('Failed to copy', 'error');
  }
}

// ── SSE ──────────────────────────────────────────────────────────
function startSSE() {
  const source = new EventSource(`${BASE}/api/events`);

  source.onopen = () => {
    document.getElementById('redis-dot').className = 'redis-dot connected';
    document.getElementById('redis-label').textContent = 'Redis connected';
  };

  source.onmessage = (e) => {
    try {
      const counts = JSON.parse(e.data);
      for (const [queueName, c] of Object.entries(counts)) {
        const q = state.queues.find(x => x.name === queueName);
        if (q) q.counts = { ...q.counts, ...c };
      }
      renderSidebar(document.getElementById('queue-search').value);
      if (state.selectedQueue) {
        const sq = state.queues.find(q => q.name === state.selectedQueue);
        if (sq) {
          updateStatusTabs(sq);
          renderProgressBar(sq);
        }
      }
    } catch {}
  };

  source.onerror = () => {
    document.getElementById('redis-dot').className = 'redis-dot error';
    document.getElementById('redis-label').textContent = 'Disconnected';
  };
}

// ── Actions ──────────────────────────────────────────────────────
async function selectQueue(name) {
  state.selectedQueue = name;
  state.selectedStatus = 'waiting';
  state.page = 1;
  state.expandedJobs.clear();

  document.getElementById('empty-state').style.display = 'none';
  const panel = document.getElementById('queue-panel');
  panel.style.display = 'flex';

  renderSidebar(document.getElementById('queue-search').value);
  await loadQueueData();

  // Close sidebar on mobile
  document.getElementById('sidebar').classList.remove('open');
}

async function selectTab(status) {
  state.selectedStatus = status;
  state.page = 1;
  state.expandedJobs.clear();
  await loadQueueData();
}

async function loadQueueData() {
  if (!state.selectedQueue) return;
  try {
    const data = await api(
      `/api/queues/${state.selectedQueue}?status=${state.selectedStatus}&page=${state.page}&page_size=${state.pageSize}`
    );
    state.jobs = data.jobs;
    renderQueueHeader(data.queue);
    renderProgressBar(data.queue);
    updateStatusTabs(data.queue);
    renderToolbar(data.queue);
    renderJobCards();
    renderPagination(data.queue);
  } catch (err) {
    toast(`Error: ${err.message}`, 'error');
  }
}

async function pauseQueue(name) {
  try {
    await api(`/api/queues/${name}/pause`, { method: 'POST' });
    toast(`"${name}" paused`, 'success');
    await refreshQueues();
    await loadQueueData();
  } catch (err) { toast(err.message, 'error'); }
}

async function resumeQueue(name) {
  try {
    await api(`/api/queues/${name}/resume`, { method: 'POST' });
    toast(`"${name}" resumed`, 'success');
    await refreshQueues();
    await loadQueueData();
  } catch (err) { toast(err.message, 'error'); }
}

async function retryJob(jobId) {
  try {
    await api(`/api/queues/${state.selectedQueue}/${jobId}/retry`, { method: 'POST' });
    toast('Job queued for retry', 'success');
    await loadQueueData();
  } catch (err) { toast(err.message, 'error'); }
}

async function retryAll() {
  try {
    await api(`/api/queues/${state.selectedQueue}/retry-all`, { method: 'POST' });
    toast('All failed jobs queued for retry', 'success');
    await loadQueueData();
  } catch (err) { toast(err.message, 'error'); }
}

async function cleanQueue() {
  try {
    await api(`/api/queues/${state.selectedQueue}/clean/${state.selectedStatus}`, { method: 'POST' });
    toast(`Cleaned ${state.selectedStatus} jobs`, 'success');
    await loadQueueData();
  } catch (err) { toast(err.message, 'error'); }
}

async function refreshQueues() {
  try {
    state.queues = await api('/api/queues');
    renderSidebar(document.getElementById('queue-search').value);
  } catch {}
}

// ── Event listeners ──────────────────────────────────────────────
document.getElementById('btn-prev').addEventListener('click', () => {
  if (state.page > 1) { state.page--; state.expandedJobs.clear(); loadQueueData(); }
});

document.getElementById('btn-next').addEventListener('click', () => {
  state.page++; state.expandedJobs.clear(); loadQueueData();
});

document.querySelectorAll('.status-tab').forEach(tab => {
  tab.addEventListener('click', () => selectTab(tab.dataset.status));
});

document.getElementById('queue-search').addEventListener('input', (e) => {
  renderSidebar(e.target.value);
});

document.getElementById('sidebar-toggle').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('open');
});

// ── Init ─────────────────────────────────────────────────────────
async function init() {
  try {
    state.queues = await api('/api/queues');
    renderSidebar();
    if (state.queues.length) await selectQueue(state.queues[0].name);
  } catch (err) {
    document.getElementById('queue-list').innerHTML =
      `<div class="loading-state"><span style="color:var(--failed)">Failed: ${err.message}</span></div>`;
  }
  startSSE();
}

init();
