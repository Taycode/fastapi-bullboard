/* ================================================================
   fastapi-bullboard — Dashboard JS
   Vanilla JS SPA: no framework, no build step.
   ================================================================ */

// ── State ────────────────────────────────────────────────────────
const state = {
  queues: [],
  selectedQueue: null,   // queue name string
  selectedStatus: 'waiting',
  page: 1,
  pageSize: 20,
  jobs: [],
  selectedJob: null,
};

const BASE = (function detectBase() {
  // The dashboard HTML is served at these sub-app routes:
  //   {mount}/                      → root
  //   {mount}/queue/{name}          → queue view
  //   {mount}/queue/{name}/{job_id} → job view
  // Strip those known suffixes from the current pathname to get the mount prefix.
  const path = window.location.pathname.replace(/\/$/, '');
  return path
    .replace(/\/queue\/[^/]+\/[^/]+$/, '')
    .replace(/\/queue\/[^/]+$/, '');
})();

// ── API helper ───────────────────────────────────────────────────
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

// ── Time formatter ───────────────────────────────────────────────
function fmtTime(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function timeAgo(ms) {
  if (!ms) return '—';
  const diff = Date.now() - ms;
  if (diff < 60000)  return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  return `${Math.floor(diff / 3600000)}h ago`;
}

// ── Toast ────────────────────────────────────────────────────────
let toastTimer;
function toast(msg, type = 'info') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3000);
}

// ── Sidebar ──────────────────────────────────────────────────────
function renderSidebar() {
  const list = document.getElementById('queue-list');
  document.getElementById('queue-count').textContent = state.queues.length;

  if (!state.queues.length) {
    list.innerHTML = '<div class="loading-state"><span>No queues registered.</span></div>';
    return;
  }

  list.innerHTML = state.queues.map(q => {
    const isActive = q.name === state.selectedQueue;
    const isPaused = q.is_paused;
    const c = q.counts;

    const badges = [];
    if (c.waiting)   badges.push(`<span class="badge badge-waiting"  data-key="${q.name}-waiting">${c.waiting}</span>`);
    if (c.active)    badges.push(`<span class="badge badge-active"   data-key="${q.name}-active">${c.active}</span>`);
    if (c.failed)    badges.push(`<span class="badge badge-failed"   data-key="${q.name}-failed">${c.failed}</span>`);
    if (c.delayed)   badges.push(`<span class="badge badge-delayed"  data-key="${q.name}-delayed">${c.delayed}</span>`);

    return `
      <div class="queue-item ${isActive ? 'active' : ''}" onclick="selectQueue('${q.name}')">
        <div class="queue-item-top">
          <span class="queue-name">${q.display_name}</span>
          <div class="queue-badges">${badges.join('')}</div>
        </div>
        ${q.description ? `<span class="queue-desc">${q.description}</span>` : ''}
        <div class="queue-item-bottom">
          <span class="queue-status ${isPaused ? 'paused' : ''}">
            <span class="dot"></span>
            ${isPaused ? 'Paused' : 'Running'}
          </span>
          ${q.read_only ? '<span class="readonly-tag">read-only</span>' : ''}
        </div>
      </div>
    `;
  }).join('');
}

// ── Count pills ──────────────────────────────────────────────────
function renderCountPills(queue) {
  const c = queue.counts;
  const statuses = [
    { key: 'waiting',   label: 'Waiting',   val: c.waiting },
    { key: 'active',    label: 'Active',    val: c.active },
    { key: 'completed', label: 'Completed', val: c.completed },
    { key: 'failed',    label: 'Failed',    val: c.failed },
    { key: 'delayed',   label: 'Delayed',   val: c.delayed },
    { key: 'paused',    label: 'Paused',    val: c.paused },
  ];

  document.getElementById('count-pills').innerHTML = statuses.map(s => `
    <div class="count-pill ${s.key} ${state.selectedStatus === s.key ? 'selected' : ''}"
         onclick="selectTab('${s.key}')">
      <span class="pill-num" id="pill-${s.key}">${s.val}</span>
      <span>${s.label}</span>
    </div>
  `).join('');
}

// ── Panel header ─────────────────────────────────────────────────
function renderPanelHeader(queue) {
  document.getElementById('panel-title').textContent = queue.display_name;
  document.getElementById('panel-desc').textContent = queue.description || '';

  const actions = document.getElementById('panel-actions');
  if (queue.read_only) {
    actions.innerHTML = '<span class="readonly-tag" style="padding:6px 10px">read-only</span>';
  } else if (queue.is_paused) {
    actions.innerHTML = `<button class="btn btn-ghost btn-sm" onclick="resumeQueue('${queue.name}')">▶ Resume</button>`;
  } else {
    actions.innerHTML = `<button class="btn btn-ghost btn-sm" onclick="pauseQueue('${queue.name}')">⏸ Pause</button>`;
  }
}

// ── Tab bar ──────────────────────────────────────────────────────
function updateTabBar() {
  document.querySelectorAll('.tab').forEach(t => {
    t.classList.toggle('active', t.dataset.status === state.selectedStatus);
  });
}

// ── Job table ────────────────────────────────────────────────────
function renderJobTable() {
  const tbody = document.getElementById('job-tbody');
  const empty = document.getElementById('table-empty');
  const table = document.getElementById('job-table');

  if (!state.jobs.length) {
    table.style.display = 'none';
    empty.style.display = 'block';
    return;
  }

  table.style.display = 'table';
  empty.style.display = 'none';

  tbody.innerHTML = state.jobs.map(job => {
    const dataPreview = JSON.stringify(job.data).slice(0, 80);
    const hasStacktrace = job.stacktrace && job.stacktrace.length;
    return `
      <tr class="job-row" onclick="openJob('${job.id}')">
        <td><span class="job-id">#${job.id}</span></td>
        <td><span class="job-name">${job.name}</span></td>
        <td><span class="job-data-preview">${dataPreview}</span></td>
        <td><span class="job-attempts">${job.attempts_made}</span></td>
        <td><span class="job-time" title="${fmtTime(job.timestamp)}">${timeAgo(job.timestamp)}</span></td>
        <td>
          <div class="job-actions">
            ${!state.queues.find(q => q.name === state.selectedQueue)?.read_only
              ? `<button class="btn-icon" title="Retry" onclick="event.stopPropagation(); retryJob('${job.id}')">↺</button>`
              : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// ── Pagination ───────────────────────────────────────────────────
function renderPagination(queue) {
  const total = queue.counts[state.selectedStatus] || 0;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  document.getElementById('pagination-info').textContent =
    `Page ${state.page} of ${totalPages}  (${total} jobs)`;
  document.getElementById('btn-prev').disabled = state.page <= 1;
  document.getElementById('btn-next').disabled = state.page >= totalPages;
}

// ── Bulk actions ─────────────────────────────────────────────────
function renderBulkActions(queue) {
  const ro = queue.read_only;
  const isFailed = state.selectedStatus === 'failed';
  document.getElementById('bulk-actions').innerHTML = !ro ? `
    ${isFailed ? `<button class="btn btn-ghost btn-sm" onclick="retryAll()">↺ Retry All</button>` : ''}
    <button class="btn btn-ghost btn-sm" onclick="cleanQueue()">🗑 Clean</button>
  ` : '';
}

// ── Job detail panel ─────────────────────────────────────────────
function renderJobDetail(job) {
  document.getElementById('detail-title').textContent = job.name;
  document.getElementById('detail-id').textContent = `Job #${job.id}`;

  const statusChip = `<span class="status-chip ${job.status}">${job.status}</span>`;

  const body = document.getElementById('detail-body');
  body.innerHTML = `
    <div class="detail-section">
      <h4>Status</h4>
      ${statusChip}
    </div>

    <div class="detail-section">
      <h4>Metadata</h4>
      <div class="detail-meta-grid">
        <div class="meta-item">
          <div class="meta-label">Created</div>
          <div class="meta-value">${fmtTime(job.timestamp)}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">Processed</div>
          <div class="meta-value">${fmtTime(job.processed_on)}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">Finished</div>
          <div class="meta-value">${fmtTime(job.finished_on)}</div>
        </div>
        <div class="meta-item">
          <div class="meta-label">Attempts</div>
          <div class="meta-value">${job.attempts_made}</div>
        </div>
      </div>
    </div>

    <div class="detail-section">
      <h4>Job Data</h4>
      <div class="code-block">${JSON.stringify(job.data, null, 2)}</div>
    </div>

    ${job.opts && Object.keys(job.opts).length ? `
    <div class="detail-section">
      <h4>Options</h4>
      <div class="code-block">${JSON.stringify(job.opts, null, 2)}</div>
    </div>` : ''}

    ${job.failed_reason ? `
    <div class="detail-section">
      <h4>Failed Reason</h4>
      <div class="stacktrace-block">${job.failed_reason}</div>
    </div>` : ''}

    ${job.stacktrace && job.stacktrace.length ? `
    <div class="detail-section">
      <h4>Stacktrace</h4>
      <div class="stacktrace-block">${job.stacktrace.join('\n')}</div>
    </div>` : ''}
  `;

  // Actions in footer
  const queue = state.queues.find(q => q.name === state.selectedQueue);
  body.insertAdjacentHTML('afterend', `
    <div class="detail-actions">
      ${!queue?.read_only && job.status === 'failed'
        ? `<button class="btn btn-primary btn-sm" onclick="retryJob('${job.id}'); closeDetail()">↺ Retry</button>`
        : ''}
      <button class="btn btn-ghost btn-sm" onclick="closeDetail()">Close</button>
    </div>
  `);

  // Open panel
  document.getElementById('detail-panel').classList.add('open');
  document.getElementById('detail-overlay').classList.add('open');
}

function closeDetail() {
  document.getElementById('detail-panel').classList.remove('open');
  document.getElementById('detail-overlay').classList.remove('open');
  // Remove actions footer if present
  const existing = document.querySelector('.detail-actions');
  if (existing) existing.remove();
}

// ── SSE — live count updates ─────────────────────────────────────
function startSSE() {
  const source = new EventSource(`${BASE}/api/events`);

  source.onopen = () => {
    const dot = document.getElementById('redis-dot');
    const label = document.getElementById('redis-label');
    dot.className = 'redis-dot connected';
    label.textContent = 'Redis connected';
  };

  source.onmessage = (e) => {
    try {
      const counts = JSON.parse(e.data);  // { queue_name: { waiting, active, ... } }
      updateCountBadges(counts);
    } catch {}
  };

  source.onerror = () => {
    const dot = document.getElementById('redis-dot');
    const label = document.getElementById('redis-label');
    dot.className = 'redis-dot error';
    label.textContent = 'Connection lost';
  };
}

function updateCountBadges(allCounts) {
  // Update sidebar badges
  for (const [queueName, counts] of Object.entries(allCounts)) {
    // Find the queue in state and update counts
    const q = state.queues.find(x => x.name === queueName);
    if (q) {
      q.counts = { ...q.counts, ...counts };
    }

    // Update individual badge elements with pop animation
    for (const [status, count] of Object.entries(counts)) {
      const key = `${queueName}-${status}`;
      const badge = document.querySelector(`[data-key="${key}"]`);
      if (badge && parseInt(badge.textContent) !== count) {
        badge.textContent = count;
        badge.classList.add('pop');
        setTimeout(() => badge.classList.remove('pop'), 200);
      }

      // Update count pill if this is the selected queue
      if (queueName === state.selectedQueue) {
        const pill = document.getElementById(`pill-${status}`);
        if (pill) pill.textContent = count;
      }
    }
  }
}

// ── Actions ──────────────────────────────────────────────────────
async function selectQueue(name) {
  state.selectedQueue = name;
  state.selectedStatus = 'waiting';
  state.page = 1;

  document.getElementById('empty-state').style.display = 'none';
  document.getElementById('queue-panel').style.display = 'flex';
  document.getElementById('queue-panel').style.flexDirection = 'column';

  renderSidebar();
  updateTabBar();
  await loadQueueData();
}

async function selectTab(status) {
  state.selectedStatus = status;
  state.page = 1;
  updateTabBar();
  await loadQueueData();
}

async function loadQueueData() {
  if (!state.selectedQueue) return;
  try {
    const data = await api(
      `/api/queues/${state.selectedQueue}?status=${state.selectedStatus}&page=${state.page}&page_size=${state.pageSize}`
    );
    state.jobs = data.jobs;
    renderPanelHeader(data.queue);
    renderCountPills(data.queue);
    renderBulkActions(data.queue);
    renderJobTable();
    renderPagination(data.queue);
  } catch (err) {
    toast(`Error loading jobs: ${err.message}`, 'error');
  }
}

async function openJob(jobId) {
  try {
    const job = await api(`/api/queues/${state.selectedQueue}/${jobId}`);
    state.selectedJob = job;
    renderJobDetail(job);
  } catch (err) {
    toast(`Could not load job: ${err.message}`, 'error');
  }
}

async function pauseQueue(name) {
  try {
    await api(`/api/queues/${name}/pause`, { method: 'POST' });
    toast(`Queue "${name}" paused`, 'success');
    await refreshQueues();
    await loadQueueData();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function resumeQueue(name) {
  try {
    await api(`/api/queues/${name}/resume`, { method: 'POST' });
    toast(`Queue "${name}" resumed`, 'success');
    await refreshQueues();
    await loadQueueData();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function retryJob(jobId) {
  try {
    await api(`/api/queues/${state.selectedQueue}/${jobId}/retry`, { method: 'POST' });
    toast('Job queued for retry', 'success');
    await loadQueueData();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function retryAll() {
  try {
    await api(`/api/queues/${state.selectedQueue}/retry-all`, { method: 'POST' });
    toast('All failed jobs queued for retry', 'success');
    await loadQueueData();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function cleanQueue() {
  try {
    await api(`/api/queues/${state.selectedQueue}/clean/${state.selectedStatus}`, { method: 'POST' });
    toast(`Cleaned ${state.selectedStatus} jobs`, 'success');
    await loadQueueData();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function refreshQueues() {
  try {
    state.queues = await api('/api/queues');
    renderSidebar();
  } catch {}
}

// ── Pagination events ────────────────────────────────────────────
document.getElementById('btn-prev').addEventListener('click', () => {
  if (state.page > 1) { state.page--; loadQueueData(); }
});

document.getElementById('btn-next').addEventListener('click', () => {
  state.page++; loadQueueData();
});

// ── Tab events ───────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => selectTab(tab.dataset.status));
});

// ── Detail overlay click to close ───────────────────────────────
document.getElementById('detail-overlay').addEventListener('click', closeDetail);
document.getElementById('btn-close-detail').addEventListener('click', closeDetail);

// ── Init ─────────────────────────────────────────────────────────
async function init() {
  try {
    state.queues = await api('/api/queues');
    renderSidebar();

    // Auto-select first queue if available
    if (state.queues.length) {
      await selectQueue(state.queues[0].name);
    }
  } catch (err) {
    document.getElementById('queue-list').innerHTML =
      `<div class="loading-state"><span style="color:var(--failed)">Failed to load: ${err.message}</span></div>`;
  }

  // Start SSE live updates
  startSSE();
}

init();
