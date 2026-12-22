/**
 * /modules/Settings/Insights/InsightsShared.js
 * Gemeinsame Helfer der Insights-Ansichten: KPI-Karte + Chart.js — gleiche Ladeweise wie modules/Dashboard/DashboardCharts.js
 * (CDN, einmal pro Seite). Farben kommen zur Laufzeit aus den Theme-Tokens (styles/theme.css),
 * nicht als Hex im Code. Jede Grafik ist unter einem Schlüssel registriert und wird vor dem
 * Neuzeichnen zerstört (sonst hängen alte Chart-Instanzen an entfernten Canvas-Elementen).
 */

import { escapeHtml } from '/src/core/utils.js';

/** KPI-Karte (ip-summary-card aus styles/components.css), Akzent über tint-*. */
export function kpiCard(label, value, { tint = 'slate', sub = '' } = {}) {
    return `
        <div class="ip-summary-card insights-kpi tint-${tint}">
            <div class="ip-summary-text">
                <span class="ip-summary-label">${escapeHtml(label)}</span>
                <span class="ip-summary-value">${escapeHtml(String(value))}</span>
                ${sub ? `<span class="insights-kpi-sub">${escapeHtml(sub)}</span>` : ''}
            </div>
        </div>`;
}

let chartJsPromise = null;
const charts = new Map();   // key → Chart-Instanz

export function ensureChartJs() {
    if (window.Chart) return Promise.resolve();
    if (!chartJsPromise) {
        chartJsPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js';
            s.onload = resolve;
            s.onerror = () => { chartJsPromise = null; reject(new Error('Chart library could not be loaded')); };
            document.head.appendChild(s);
        });
    }
    return chartJsPromise;
}

/** Theme-Token lesen (z. B. '--blue'). */
export function token(name, fallback = '') {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
}

/** Reihenfarben aus den Tint-Tokens — Reihenfolge fest, damit Farben stabil bleiben. */
function seriesColors() {
    return ['--blue', '--green', '--amber', '--purple', '--red', '--brand-gold', '--color-primary', '--slate']
        .map(t => token(t, 'gray'));
}

function destroyChart(key) {
    const c = charts.get(key);
    if (c) {
        c.destroy();
        charts.delete(key);
    }
}

export function destroyAllCharts() {
    for (const key of [...charts.keys()]) destroyChart(key);
}

/**
 * Gestapeltes Säulendiagramm.
 * @param {string} key          Registrierungs-Schlüssel
 * @param {HTMLCanvasElement} canvas
 * @param {string[]} labels
 * @param {{label:string, data:number[], color?:string}[]} series
 * @param {{ valueFormat?: (n:number)=>string }} [opts]
 */
export async function drawStackedBars(key, canvas, labels, series, opts = {}) {
    await ensureChartJs();
    destroyChart(key);
    if (!canvas || !canvas.isConnected) return;

    const colors = seriesColors();
    const muted = token('--color-text-muted', 'gray');
    const grid = token('--color-border-light', 'lightgray');
    const fmt = opts.valueFormat || (n => String(n));

    // eslint-disable-next-line no-undef
    const chart = new Chart(canvas, {
        type: 'bar',
        data: {
            labels,
            datasets: series.map((s, i) => ({
                label: s.label,
                data: s.data,
                backgroundColor: s.color || colors[i % colors.length],
                borderWidth: 0,
                maxBarThickness: 36,
            })),
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { position: 'bottom', labels: { color: muted, boxWidth: 12, boxHeight: 12 } },
                tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)}` } },
            },
            scales: {
                x: { stacked: true, ticks: { color: muted }, grid: { display: false } },
                y: { stacked: true, beginAtZero: true, ticks: { color: muted, callback: (v) => fmt(v) }, grid: { color: grid } },
            },
        },
    });
    charts.set(key, chart);
}
