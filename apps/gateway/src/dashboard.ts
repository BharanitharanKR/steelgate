/**
 * Returns the built-in SteelGate Control Plane UI served at GET /.
 */
export function renderDashboardHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SteelGate — MCP & AI Tool Control Plane</title>
  <style>
    :root {
      --bg: #090c10;
      --panel: #11161d;
      --border: #1f2937;
      --text: #e5e7eb;
      --muted: #9ca3af;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --danger: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 16px 24px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 18px; }
    .badge {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      color: var(--accent);
    }
    .btn {
      cursor: pointer;
      border: 1px solid var(--border);
      background: #18202c;
      color: var(--text);
      padding: 7px 13px;
      border-radius: 8px;
      font-weight: 600;
      font-size: 13px;
    }
    .btn-danger { background: rgba(239, 68, 68, 0.15); border-color: var(--danger); color: #fecaca; }
    .btn-ok { background: rgba(34, 197, 94, 0.15); border-color: var(--ok); color: #bbf7d0; }
    main { max-width: 1240px; margin: 0 auto; padding: 24px; display: grid; gap: 20px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .card h2 { margin: 0 0 12px; font-size: 15px; color: var(--text); }
    .stat-label { font-size: 12px; color: var(--muted); }
    .stat-value { font-size: 24px; font-weight: 700; margin-top: 4px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; font-size: 12px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: #93c5fd; }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
    }
    .pill-success { background: rgba(34, 197, 94, 0.15); color: #86efac; }
    .pill-blocked, .pill-rejected { background: rgba(239, 68, 68, 0.15); color: #fca5a5; }
    .pill-pending { background: rgba(245, 158, 11, 0.15); color: #fcd34d; }
    form.inline { display: grid; gap: 8px; }
    input, select {
      background: #0b1017;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
      font-size: 13px;
    }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span>STEELGATE</span>
      <span class="badge">MCP Control Plane</span>
      <span class="badge" id="sse-status">SSE connecting...</span>
    </div>
    <button id="kill-btn" class="btn btn-danger" onclick="toggleKillSwitch()">Kill Switch: OFF</button>
  </header>
  <main>
    <section class="stats">
      <div class="card"><div class="stat-label">Upstreams</div><div class="stat-value" id="stat-upstreams">0</div></div>
      <div class="card"><div class="stat-label">Virtual Endpoints</div><div class="stat-value" id="stat-endpoints">0</div></div>
      <div class="card"><div class="stat-label">Pending Approvals</div><div class="stat-value" id="stat-approvals">0</div></div>
      <div class="card"><div class="stat-label">Recent Tool Calls</div><div class="stat-value" id="stat-logs">0</div></div>
    </section>

    <section class="card">
      <h2>Pending Human Approvals (HITL)</h2>
      <table>
        <thead><tr><th>Tool</th><th>Endpoint</th><th>Reason</th><th>Arguments</th><th>Action</th></tr></thead>
        <tbody id="approvals-body"><tr><td colspan="5" style="color:var(--muted)">No pending approvals.</td></tr></tbody>
      </table>
    </section>

    <section class="card">
      <h2>Live Tool Call Inspector</h2>
      <table>
        <thead><tr><th>Time</th><th>Tool</th><th>Verdict</th><th>Status</th><th>Latency</th><th>Summary</th></tr></thead>
        <tbody id="logs-body"><tr><td colspan="6" style="color:var(--muted)">Waiting for tool calls...</td></tr></tbody>
      </table>
    </section>

    <section class="grid-2">
      <div class="card">
        <h2>Add Encrypted Secret</h2>
        <form class="inline" onsubmit="saveSecret(event)">
          <input id="sec-key" placeholder="Key name (e.g. GITHUB_TOKEN)" required />
          <input id="sec-val" type="password" placeholder="Secret value (AES-256-GCM encrypted)" required />
          <button class="btn btn-ok" type="submit">Save Secret</button>
        </form>
        <div id="secrets-list" style="margin-top:10px;font-size:12px;color:var(--muted)"></div>
      </div>

      <div class="card">
        <h2>Add Policy Rule</h2>
        <form class="inline" onsubmit="savePolicy(event)">
          <input id="pol-name" placeholder="Rule name" required />
          <input id="pol-pattern" placeholder="Tool glob (e.g. github__create_*)" required />
          <select id="pol-effect">
            <option value="allow">allow</option>
            <option value="require_approval">require_approval</option>
            <option value="deny">deny</option>
          </select>
          <button class="btn btn-ok" type="submit">Create Policy</button>
        </form>
      </div>
    </section>
  </main>

  <script>
    let killSwitchActive = false;

    async function refreshAll() {
      const [ups, eps, apps, logs, ks, secs] = await Promise.all([
        fetch('/api/upstreams').then(r => r.json()),
        fetch('/api/endpoints').then(r => r.json()),
        fetch('/api/approvals?status=pending').then(r => r.json()),
        fetch('/api/logs?limit=30').then(r => r.json()),
        fetch('/api/kill-switch').then(r => r.json()),
        fetch('/api/secrets').then(r => r.json()),
      ]);
      document.getElementById('stat-upstreams').textContent = ups.upstreams.length;
      document.getElementById('stat-endpoints').textContent = eps.endpoints.length;
      document.getElementById('stat-approvals').textContent = apps.approvals.length;
      document.getElementById('stat-logs').textContent = logs.logs.length;

      killSwitchActive = Boolean(ks.killSwitchActive);
      const killBtn = document.getElementById('kill-btn');
      killBtn.textContent = killSwitchActive ? 'Kill Switch: ACTIVE (Click to Resume)' : 'Kill Switch: OFF';

      const ab = document.getElementById('approvals-body');
      ab.innerHTML = apps.approvals.length
        ? apps.approvals.map(a => \`<tr>
            <td><code>\${a.qualifiedToolName}</code></td>
            <td>\${a.endpointName}</td>
            <td>\${a.reason}</td>
            <td><code>\${JSON.stringify(a.argumentsRedacted)}</code></td>
            <td>
              <button class="btn btn-ok" onclick="resolveApproval('\${a.id}','approved')">Approve</button>
              <button class="btn btn-danger" onclick="resolveApproval('\${a.id}','rejected')">Reject</button>
            </td>
          </tr>\`).join('')
        : '<tr><td colspan="5" style="color:var(--muted)">No pending approvals.</td></tr>';

      const lb = document.getElementById('logs-body');
      lb.innerHTML = logs.logs.length
        ? logs.logs.map(l => \`<tr>
            <td>\${new Date(l.createdAt).toLocaleTimeString()}</td>
            <td><code>\${l.qualifiedToolName}</code></td>
            <td>\${l.policyVerdict}</td>
            <td><span class="pill pill-\${l.status === 'success' ? 'success' : 'blocked'}">\${l.status}</span></td>
            <td>\${l.latencyMs}ms</td>
            <td>\${l.resultSummary || ''}</td>
          </tr>\`).join('')
        : '<tr><td colspan="6" style="color:var(--muted)">Waiting for tool calls...</td></tr>';

      document.getElementById('secrets-list').textContent =
        'Stored keys: ' + (secs.secrets.map(s => s.keyName).join(', ') || 'none');
    }

    async function resolveApproval(id, status) {
      await fetch('/api/approvals/' + id + '/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, reviewer: 'dashboard' }),
      });
      refreshAll();
    }

    async function toggleKillSwitch() {
      await fetch('/api/kill-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: !killSwitchActive, reason: 'Toggled from dashboard' }),
      });
      refreshAll();
    }

    async function saveSecret(e) {
      e.preventDefault();
      await fetch('/api/secrets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keyName: document.getElementById('sec-key').value,
          value: document.getElementById('sec-val').value,
        }),
      });
      e.target.reset();
      refreshAll();
    }

    async function savePolicy(e) {
      e.preventDefault();
      await fetch('/api/policies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: document.getElementById('pol-name').value,
          toolPattern: document.getElementById('pol-pattern').value,
          effect: document.getElementById('pol-effect').value,
          priority: 50,
          enabled: true,
        }),
      });
      e.target.reset();
      refreshAll();
    }

    const es = new EventSource('/api/events');
    es.addEventListener('connected', () => {
      document.getElementById('sse-status').textContent = 'SSE Live';
    });
    ['tool_call', 'approval_required', 'approval_resolved', 'kill_switch'].forEach(ev => {
      es.addEventListener(ev, refreshAll);
    });
    refreshAll();
  </script>
</body>
</html>`;
}
