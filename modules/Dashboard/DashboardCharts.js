/**
 * /modules/Dashboard/DashboardCharts.js
 *
 * Lädt Stats vom Backend und rendert 3 Charts mit Chart.js (CDN).
 * Wird vom Dashboard-Modul eingebunden via:
 *   import { renderDashboardCharts } from '/modules/Dashboard/DashboardCharts.js';
 *   renderDashboardCharts(containerEl);
 */

let _chartJsLoaded = false;
async function ensureChartJs() {
  if (_chartJsLoaded || window.Chart) { _chartJsLoaded = true; return; }
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js';
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
  _chartJsLoaded = true;
}

export async function renderDashboardCharts(container) {
  if (!container) return;
  await ensureChartJs();

  container.innerHTML = `
    <div class="dash-charts-grid">
      <div class="dash-chart-card"><h4>Services per Month</h4><div class="dash-chart-box"><canvas id="dch-services"></canvas></div></div>
      <div class="dash-chart-card"><h4>Top 10 Repertoire (Academic Year)</h4><div class="dash-chart-box"><canvas id="dch-repertoire"></canvas></div></div>
      <div class="dash-chart-card"><h4>Absences per Member (90 Days)</h4><div class="dash-chart-box"><canvas id="dch-absences"></canvas></div></div>
    </div>
  `;

  try {
    const r = await fetch('/api/dashboard-stats.php');
    const d = await r.json();
    if (!r.ok) {
      container.innerHTML = `<div class="dash-error">Error: ${d.error || r.status}</div>`;
      return;
    }
    drawLine('dch-services', d.services_per_month || [], 'month', 'count');
    drawBar('dch-repertoire', d.top_repertoire || [], 'title', 'uses');
    drawBar('dch-absences', d.absences_per_user || [], 'name', 'count');
  } catch (e) {
    container.innerHTML = `<div class="dash-error">${e.message}</div>`;
  }
}

function drawLine(canvasId, rows, labelKey, valueKey) {
  const ctx = document.getElementById(canvasId);
  if (!ctx || !rows.length) return;
  // eslint-disable-next-line no-undef
  new Chart(ctx, {
    type: 'line',
    data: {
      labels: rows.map(r => r[labelKey]),
      datasets: [{
        label: 'Services', data: rows.map(r => r[valueKey]),
        borderColor: '#667eea', backgroundColor: 'rgba(102,126,234,0.15)', fill: true, tension: 0.3,
      }],
    },
    options: { plugins: { legend: { display: false } }, responsive: true, maintainAspectRatio: false },
  });
}
function drawBar(canvasId, rows, labelKey, valueKey) {
  const ctx = document.getElementById(canvasId);
  if (!ctx || !rows.length) return;
  // eslint-disable-next-line no-undef
  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: rows.map(r => (r[labelKey] || '').slice(0, 22)),
      datasets: [{
        data: rows.map(r => r[valueKey]),
        backgroundColor: '#a5b4fc', borderColor: '#4f46e5', borderWidth: 1,
      }],
    },
    options: { indexAxis: 'y', plugins: { legend: { display: false } }, responsive: true, maintainAspectRatio: false },
  });
}
