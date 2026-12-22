/**
 * /src/core/ai-sidebar.js
 *
 * Verkabelung der AI-Sidebar (Chat / Search / Insights).
 *
 * Backend-Endpoints (alle POST mit X-CSRF-Token, der globale Interceptor regelt):
 *   /api/ai-chat.php     { messages } → { reply }
 *   /api/ai-search.php   { query }    → { summary, results }
 *   /api/ai-insights.php (GET)        → { insights, generated_at }
 */

import { logger } from './logger.js';
import { eventBus } from './event-bus.js';
import { authService } from './auth-service.js';

const STORAGE_KEY_OPEN = 'ai_sidebar_open';
const STORAGE_KEY_CHAT = 'ai_chat_history';
const STORAGE_KEY_FLOAT = 'ai_sidebar_float'; // JSON { on: 1, left, top }

const CHAT_TIMEOUT_MS = 150000;        // AbortController-Timeout pro Versuch
const CHAT_RETRY_DELAYS = [1000, 3000]; // Backoff bei Netzwerkfehlern (max 2 Retries)

let chatHistory = []; // [{role, content}, ...]
let chatInFlight = false;

export function initAISidebar() {
  const toggle = document.getElementById('ai-toggle');
  const sidebar = document.getElementById('ai-sidebar');
  const closeBtn = sidebar?.querySelector('.ai-sidebar-close');
  if (!toggle || !sidebar) return;

  // Admin-only — non-admins never see the AI toggle button or sidebar
  if (!authService.isAdmin?.() || !authService.canUseAi?.()) return;

  toggle.style.display = '';

  // Open / Close
  toggle.addEventListener('click', () => openSidebar());
  closeBtn?.addEventListener('click', () => closeSidebar());

  // Tabs
  sidebar.querySelectorAll('.ai-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.aiTab;
      sidebar.querySelectorAll('.ai-tab').forEach(t => t.classList.toggle('active', t === tab));
      sidebar.querySelectorAll('.ai-pane').forEach(p => p.classList.toggle('active', p.dataset.aiPane === target));
      if (target === 'insights') loadInsights();
    });
  });

  // Restore open-state
  if (localStorage.getItem(STORAGE_KEY_OPEN) === '1') openSidebar(false);

  // Restore chat history
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY_CHAT) || '[]');
    if (Array.isArray(stored)) {
      chatHistory = stored;
      renderChatHistory();
    }
  } catch {}

  wireChat();
  wireSearch();
  wireFloat(sidebar);

  // Cmd+K / Ctrl+K → öffne Sidebar mit Search; Esc → schließen
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openSidebar();
      sidebar.querySelector('.ai-tab[data-ai-tab="search"]')?.click();
      document.getElementById('ai-search-input')?.focus();
    }
    if (e.key === 'Escape' && document.body.classList.contains('ai-sidebar-open')) {
      closeSidebar();
    }
  });
}

function openSidebar(persist = true) {
  document.body.classList.add('ai-sidebar-open');
  document.getElementById('ai-sidebar')?.setAttribute('aria-hidden', 'false');
  if (persist) localStorage.setItem(STORAGE_KEY_OPEN, '1');
}

function closeSidebar() {
  document.body.classList.remove('ai-sidebar-open');
  document.getElementById('ai-sidebar')?.setAttribute('aria-hidden', 'true');
  localStorage.removeItem(STORAGE_KEY_OPEN);
}

// ─────────────── FLOATING WINDOW (abdockbar + draggable) ───────────────

let floatBtn = null;

function wireFloat(sidebar) {
  const header = sidebar.querySelector('.ai-sidebar-header');
  if (!header) return;

  // Float/Dock-Button in den Header injizieren (vor dem Close-Button)
  floatBtn = document.createElement('button');
  floatBtn.type = 'button';
  floatBtn.className = 'ai-float-btn';
  floatBtn.setAttribute('aria-label', 'Pop out as window');
  header.appendChild(floatBtn);
  updateFloatBtn(false);

  floatBtn.addEventListener('click', () => {
    setFloating(sidebar, !sidebar.classList.contains('floating'));
  });

  // Drag via Pointer Events am Header (nur im Float-Modus)
  header.addEventListener('pointerdown', (e) => {
    if (!sidebar.classList.contains('floating')) return;
    if (e.target.closest('button, .ai-tab, input, textarea')) return; // Interaktives nicht kapern
    const rect = sidebar.getBoundingClientRect();
    const drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    sidebar.classList.add('ai-dragging');
    header.setPointerCapture(e.pointerId);
    e.preventDefault();

    const onMove = (ev) => {
      applyFloatPos(sidebar, ev.clientX - drag.dx, ev.clientY - drag.dy);
    };
    const onUp = (ev) => {
      header.removeEventListener('pointermove', onMove);
      header.removeEventListener('pointerup', onUp);
      header.removeEventListener('pointercancel', onUp);
      try { header.releasePointerCapture(ev.pointerId); } catch {}
      sidebar.classList.remove('ai-dragging');
      persistFloat(sidebar);
    };
    header.addEventListener('pointermove', onMove);
    header.addEventListener('pointerup', onUp);
    header.addEventListener('pointercancel', onUp);
  });

  // Position bei Fenster-Resize im Viewport halten
  window.addEventListener('resize', () => {
    if (!sidebar.classList.contains('floating')) return;
    const rect = sidebar.getBoundingClientRect();
    applyFloatPos(sidebar, rect.left, rect.top);
    persistFloat(sidebar);
  });

  // Float-Zustand wiederherstellen
  const stored = readFloatState();
  if (stored?.on) setFloating(sidebar, true, stored);
}

function readFloatState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY_FLOAT) || 'null');
    return (s && typeof s === 'object') ? s : null;
  } catch { return null; }
}

function persistFloat(sidebar) {
  if (!sidebar.classList.contains('floating')) {
    localStorage.removeItem(STORAGE_KEY_FLOAT);
    return;
  }
  const rect = sidebar.getBoundingClientRect();
  try {
    localStorage.setItem(STORAGE_KEY_FLOAT, JSON.stringify({
      on: 1,
      left: Math.round(rect.left),
      top: Math.round(rect.top),
    }));
  } catch {}
}

/** Setzt left/top viewport-geclamped (nur funktionale Positionierung, kein visueller State). */
function applyFloatPos(sidebar, left, top) {
  const rect = sidebar.getBoundingClientRect();
  const maxLeft = Math.max(0, window.innerWidth - Math.min(rect.width || 420, window.innerWidth));
  const maxTop  = Math.max(0, window.innerHeight - 56); // Header bleibt immer greifbar
  const l = Math.min(Math.max(0, left), maxLeft);
  const t = Math.min(Math.max(0, top), maxTop);
  sidebar.style.left = `${l}px`;
  sidebar.style.top = `${t}px`;
}

function setFloating(sidebar, on, stored = null) {
  sidebar.classList.toggle('floating', on);
  if (on) {
    const s = stored || readFloatState() || {};
    const defLeft = window.innerWidth - 460;
    const defTop = 70;
    applyFloatPos(
      sidebar,
      Number.isFinite(s.left) ? s.left : defLeft,
      Number.isFinite(s.top) ? s.top : defTop
    );
    persistFloat(sidebar);
  } else {
    sidebar.style.left = '';
    sidebar.style.top = '';
    localStorage.removeItem(STORAGE_KEY_FLOAT);
  }
  updateFloatBtn(on);
  logger.info(`[AI-Sidebar] Modus: ${on ? 'floating' : 'docked'}`);
}

function updateFloatBtn(floating) {
  if (!floatBtn) return;
  floatBtn.textContent = floating ? '⇥' : '⧉';
  floatBtn.title = floating ? 'Dock to side' : 'Pop out as window';
  floatBtn.setAttribute('aria-label', floatBtn.title);
}

// ─────────────── CHAT ───────────────

function wireChat() {
  const form = document.getElementById('ai-chat-form');
  const input = document.getElementById('ai-chat-input');
  if (!form || !input) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (chatInFlight) return; // Guard gegen Doppel-Submit
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    await sendChat(text);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
}

async function sendChat(userText) {
  appendChatMessage('user', userText);
  chatHistory.push({ role: 'user', content: userText });
  persistChat();
  await performChatRequest();
}

/** Schickt die aktuelle chatHistory ans Backend — mit Timeout, Retries und Retry-Button. */
async function performChatRequest() {
  setChatBusy(true);
  const thinkingId = appendChatMessage('bot', '', true);

  try {
    const data = await fetchChatWithRetry();
    document.getElementById(thinkingId)?.remove();
    appendChatMessage('bot', data.reply);
    chatHistory.push({ role: 'assistant', content: data.reply });
    persistChat();
  } catch (e) {
    document.getElementById(thinkingId)?.remove();
    logger.error('[AI-Sidebar] Chat-Request fehlgeschlagen:', e);
    appendChatError(e.message || 'Unknown error');
  } finally {
    // Input darf NIE dauerhaft gesperrt bleiben
    setChatBusy(false);
  }
}

/**
 * Fetch mit AbortController-Timeout (150s) und bis zu 2 automatischen Retries
 * (Backoff 1s/3s) — aber NUR bei Netzwerkfehler/Timeout, also wenn der Server
 * gar nicht (vollständig) geantwortet hat. HTTP-Fehler (4xx/5xx) werden nicht
 * automatisch wiederholt: der Server hat den Request bereits verarbeitet.
 */
async function fetchChatWithRetry() {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CHAT_TIMEOUT_MS);
    try {
      const resp = await fetch('/api/ai-chat.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: chatHistory }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);

      // IMMER zuerst resp.ok prüfen — resp.json() auf Nicht-JSON wirft in Safari
      // "The string did not match the expected pattern".
      if (!resp.ok) {
        let msg = `Error ${resp.status}`;
        try {
          const err = await resp.json();
          if (err?.error) msg = err.error;
        } catch { /* Nicht-JSON-Fehlerseite (z.B. Gateway-Timeout-HTML) */ }
        const httpErr = new Error(msg);
        httpErr.noRetry = true;
        throw httpErr;
      }

      let data;
      try {
        data = await resp.json();
      } catch {
        const parseErr = new Error('Invalid server response (not JSON).');
        parseErr.noRetry = true;
        throw parseErr;
      }
      if (typeof data?.reply !== 'string') {
        const shapeErr = new Error('Invalid server response.');
        shapeErr.noRetry = true;
        throw shapeErr;
      }
      return data;
    } catch (e) {
      clearTimeout(timer);
      const isTimeout = e.name === 'AbortError';
      if (e.noRetry || attempt >= CHAT_RETRY_DELAYS.length) {
        throw isTimeout ? new Error('Timeout — the assistant did not respond in time.') : e;
      }
      const delay = CHAT_RETRY_DELAYS[attempt];
      logger.warn(`[AI-Sidebar] ${isTimeout ? 'Timeout' : 'Netzwerkfehler'} — Retry ${attempt + 1}/${CHAT_RETRY_DELAYS.length} in ${delay}ms`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

/** Sperrt Eingabe + Senden-Button während ein Request läuft. */
function setChatBusy(busy) {
  chatInFlight = busy;
  const input = document.getElementById('ai-chat-input');
  const sendBtn = document.querySelector('#ai-chat-form button[type="submit"]');
  if (input) input.disabled = busy;
  if (sendBtn) sendBtn.disabled = busy;
  if (!busy) input?.focus();
}

/** Freundliche Fehlermeldung mit manuellem Retry-Button (statt Einfrieren). */
function appendChatError(message) {
  const container = document.getElementById('ai-chat-messages');
  if (!container) return;
  const div = document.createElement('div');
  div.className = 'ai-message ai-message-bot ai-message-error';
  div.innerHTML = `<div class="ai-message-bubble ai-plain">${escapeHtml(message)}</div>`;

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'ai-retry-btn';
  retryBtn.textContent = 'Try again';
  retryBtn.addEventListener('click', async () => {
    if (chatInFlight) return;
    div.remove();
    await performChatRequest(); // chatHistory enthält die User-Message noch
  });
  div.querySelector('.ai-message-bubble').appendChild(retryBtn);

  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

function appendChatMessage(role, text, thinking = false) {
  const container = document.getElementById('ai-chat-messages');
  if (!container) return null;
  const id = `aimsg_${Date.now()}_${Math.random().toString(36).slice(2,6)}`;
  const cls = role === 'user' ? 'ai-message-user' : 'ai-message-bot';
  const thinkCls = thinking ? ' ai-message-thinking' : '';
  const div = document.createElement('div');
  div.id = id;
  div.className = `ai-message ${cls}${thinkCls}`;
  // User-Nachrichten immer plain (kein Markdown rendern — verhindert Injection durch eigene Eingabe).
  // Bot-Nachrichten als Markdown rendern (GFM-Subset, sicher via escapeHtml vor dem Tokenizing).
  const bubbleHtml = role === 'user'
    ? `<div class="ai-message-bubble ai-plain">${escapeHtml(text)}</div>`
    : `<div class="ai-message-bubble ai-markdown">${renderMarkdown(text)}</div>`;
  div.innerHTML = bubbleHtml;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return id;
}

// ─────────── Minimal, sicherer Markdown-Renderer (GFM-Subset) ───────────
// Unterstützt: Überschriften, Listen (verschachtelt), Tabellen, Blockquotes,
// Code-Blocks/-Inline, **bold**, *italic*, `code`, [link](url), horizontale Linien.
// Sicherheit: Jeder User-/AI-Text wird VOR dem Tokenizing mit escapeHtml() entschärft;
// Markdown-Syntax wird dann als Markup zurück-eingesetzt.
function renderMarkdown(src) {
  if (!src) return '';
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  let out = '';
  let i = 0;

  const isBlankLine = (l) => /^\s*$/.test(l);

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block ``` or ~~~
    const fence = line.match(/^(\s*)(`{3,}|~{3,})\s*([\w+-]*)\s*$/);
    if (fence) {
      const marker = fence[2];
      const lang = fence[3] || '';
      i++;
      const code = [];
      while (i < lines.length && !lines[i].startsWith(marker[0].repeat(marker.length))) {
        code.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // schließendes Fence überspringen
      out += `<pre class="ai-md-code"><code${lang ? ` class="lang-${escapeAttr(lang)}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`;
      continue;
    }

    // Blank line
    if (isBlankLine(line)) { i++; continue; }

    // Heading
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      const lvl = h[1].length;
      out += `<h${lvl} class="ai-md-h${lvl}">${renderInline(h[2])}</h${lvl}>`;
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      out += '<hr class="ai-md-hr">';
      i++;
      continue;
    }

    // Blockquote (sammle aufeinanderfolgende > Zeilen)
    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out += `<blockquote class="ai-md-quote">${renderMarkdown(quote.join('\n'))}</blockquote>`;
      continue;
    }

    // Tabelle: Header-Zeile + Separator-Zeile mit Pipes
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[-:\s|]+\|?\s*$/.test(lines[i + 1])) {
      const header = splitTableRow(lines[i]);
      const align = splitTableRow(lines[i + 1]).map(c => {
        if (/^:-+:$/.test(c.trim())) return 'center';
        if (/^-+:$/.test(c.trim())) return 'right';
        return 'left';
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && !isBlankLine(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      out += '<div class="ai-md-table-wrap"><table class="ai-md-table"><thead><tr>';
      header.forEach((c, idx) => {
        out += `<th style="text-align:${align[idx] || 'left'}">${renderInline(c)}</th>`;
      });
      out += '</tr></thead><tbody>';
      rows.forEach(r => {
        out += '<tr>';
        r.forEach((c, idx) => {
          out += `<td style="text-align:${align[idx] || 'left'}">${renderInline(c)}</td>`;
        });
        out += '</tr>';
      });
      out += '</tbody></table></div>';
      continue;
    }

    // Liste (ungeordnet oder geordnet) — inkl. einfacher Verschachtelung via Einrückung
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const { html, next } = parseList(lines, i);
      out += html;
      i = next;
      continue;
    }

    // Paragraph (bis Leerzeile oder Blockstart)
    const paraLines = [];
    while (i < lines.length && !isBlankLine(lines[i]) && !isBlockStart(lines[i])) {
      paraLines.push(lines[i]);
      i++;
    }
    out += `<p class="ai-md-p">${renderInline(paraLines.join('\n'))}</p>`;
  }

  return out;
}

function isBlockStart(line) {
  return /^(#{1,6}\s|\s*>\s?|\s*([-*+]|\d+\.)\s+|(\s*)(`{3,}|~{3,}))/.test(line)
      || /^\s*([-*_])\s*(\1\s*){2,}$/.test(line);
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map(c => c.trim());
}

function parseList(lines, start) {
  const baseIndent = (lines[start].match(/^(\s*)/) || ['', ''])[1].length;
  const ordered = /^\s*\d+\.\s+/.test(lines[start]);
  const tag = ordered ? 'ol' : 'ul';
  let html = `<${tag} class="ai-md-list">`;
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) { i++; continue; }
    const indent = (line.match(/^(\s*)/) || ['', ''])[1].length;
    if (indent < baseIndent) break;

    const m = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)$/);
    if (!m || indent > baseIndent) break;

    // Sammle Content dieses Items (inkl. eingerückter Folgezeilen)
    const itemContent = [m[1]];
    i++;
    while (i < lines.length) {
      const nl = lines[i];
      if (/^\s*$/.test(nl)) { i++; continue; }
      const ni = (nl.match(/^(\s*)/) || ['', ''])[1].length;
      if (ni > baseIndent) {
        // Verschachtelt — als eigenständiger Sub-Block behandeln
        const subStart = i;
        let subEnd = i;
        while (subEnd < lines.length) {
          const sl = lines[subEnd];
          if (/^\s*$/.test(sl)) { subEnd++; continue; }
          const si = (sl.match(/^(\s*)/) || ['', ''])[1].length;
          if (si <= baseIndent) break;
          subEnd++;
        }
        const subBlock = lines.slice(subStart, subEnd).map(l => l.slice(baseIndent + 2)).join('\n');
        itemContent.push('\n' + subBlock);
        i = subEnd;
      } else {
        break;
      }
    }

    const joined = itemContent.join('\n').trim();
    // Wenn Item Sub-Blöcke enthält (mehrere Zeilen mit Blockelementen), rekursiv rendern
    const hasSubBlock = /\n\s*([-*+]|\d+\.|>|#{1,6}\s)/.test('\n' + joined);
    html += `<li>${hasSubBlock ? renderMarkdown(joined) : renderInline(joined)}</li>`;
  }

  html += `</${tag}>`;
  return { html, next: i };
}

function renderInline(text) {
  // 1. Escapen
  let s = escapeHtml(text);
  // 2. Inline-Code (Backticks) — Platzhalter schützen
  const codeStore = [];
  s = s.replace(/`([^`\n]+)`/g, (_, code) => {
    codeStore.push(code);
    return `\u0000C${codeStore.length - 1}\u0000`;
  });
  // 3. Links [text](url) — nur http(s), mailto, / (relativ)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_, label, url, title) => {
    if (!/^(https?:\/\/|mailto:|\/)/i.test(url)) return _;
    const t = title ? ` title="${escapeAttr(title)}"` : '';
    return `<a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer"${t}>${label}</a>`;
  });
  // 4. Bold **x** / __x__
  s = s.replace(/\*\*([^\s*][^*]*?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^\s_][^_]*?)__/g, '<strong>$1</strong>');
  // 5. Italic *x* / _x_   (simpler Ansatz: nicht direkt nach/vor Wortzeichen)
  s = s.replace(/(^|[\s(])\*([^\s*][^*\n]*?)\*(?=$|[\s).,!?;:])/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\s(])_([^\s_][^_\n]*?)_(?=$|[\s).,!?;:])/g, '$1<em>$2</em>');
  // 6. Soft breaks: einzelne \n innerhalb Absatz → <br>
  s = s.replace(/\n/g, '<br>');
  // 7. Code-Platzhalter wieder einsetzen
  s = s.replace(/\u0000C(\d+)\u0000/g, (_, idx) => `<code class="ai-md-inline-code">${escapeHtml(codeStore[+idx])}</code>`);
  return s;
}

function escapeAttr(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function renderChatHistory() {
  const container = document.getElementById('ai-chat-messages');
  if (!container) return;
  // Keep the welcome bubble (first child)
  while (container.children.length > 1) container.lastChild.remove();
  for (const m of chatHistory) {
    appendChatMessage(m.role === 'user' ? 'user' : 'bot', typeof m.content === 'string' ? m.content : '');
  }
}

function persistChat() {
  // Nur die letzten 20 Messages speichern (damit localStorage-Quota nicht voll läuft)
  const trimmed = chatHistory.slice(-20);
  try { localStorage.setItem(STORAGE_KEY_CHAT, JSON.stringify(trimmed)); } catch {}
}

// ─────────────── SEARCH ───────────────

function wireSearch() {
  const form = document.getElementById('ai-search-form');
  const input = document.getElementById('ai-search-input');
  const resultsEl = document.getElementById('ai-search-results');
  if (!form || !input || !resultsEl) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    resultsEl.innerHTML = '<div class="ai-search-result-item">Searching…</div>';

    try {
      const resp = await fetch('/api/ai-search.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: q }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        resultsEl.innerHTML = `<div class="ai-search-result-item">Error: ${escapeHtml(data.error || '')}</div>`;
        return;
      }
      renderSearchResults(data, resultsEl);
    } catch (e) {
      resultsEl.innerHTML = `<div class="ai-search-result-item">Connection error: ${escapeHtml(e.message)}</div>`;
    }
  });
}

function renderSearchResults(data, el) {
  let html = `<div class="ai-search-result-item" style="background:#eef2ff"><strong>${escapeHtml(data.summary || '')}</strong></div>`;
  for (const r of (data.results || [])) {
    const items = Array.isArray(r.result) ? r.result : (r.result?.error ? [] : [r.result]);
    if (!items.length) continue;
    html += `<div class="ai-search-result-item">
      <div style="font-size:11px;color:#6b7280;margin-bottom:4px;">via ${escapeHtml(r.tool)}</div>`;
    items.slice(0, 10).forEach(item => {
      html += `<div style="margin-bottom:6px;">${formatSearchItem(item)}</div>`;
    });
    if (items.length > 10) html += `<div style="font-size:11px;color:#9ca3af">+ ${items.length - 10} more</div>`;
    html += `</div>`;
  }
  el.innerHTML = html;
}

function formatSearchItem(item) {
  if (typeof item !== 'object' || item === null) return escapeHtml(String(item));
  // Bevorzuge typische Anzeige-Felder
  const title = item.Title || item.Komponist || item.Vorname || item.Feast || item.Datum || JSON.stringify(item).slice(0, 80);
  const sub = [item.Datum, item.Uhrzeit, item.Email, item.Category].filter(Boolean).join(' · ');
  return `<strong>${escapeHtml(String(title))}</strong>${sub ? `<br><span style="font-size:12px;color:#6b7280">${escapeHtml(sub)}</span>` : ''}`;
}

// ─────────────── INSIGHTS ───────────────

let insightsLoaded = false;
async function loadInsights() {
  if (insightsLoaded) return;
  const container = document.getElementById('ai-insights-cards');
  const loading = document.querySelector('.ai-insights-loading');
  if (!container) return;
  try {
    const resp = await fetch('/api/ai-insights.php');
    const data = await resp.json();
    if (loading) loading.style.display = 'none';
    if (!resp.ok) {
      container.innerHTML = `<div class="ai-insight-card">Error: ${escapeHtml(data.error || '')}</div>`;
      return;
    }
    container.innerHTML = (data.insights || []).map(i => `
      <div class="ai-insight-card">
        <div class="ai-insight-title">${escapeHtml(i.title || '')}</div>
        <div>${escapeHtml(i.body || '')}</div>
      </div>
    `).join('');
    insightsLoaded = true;
  } catch (e) {
    if (loading) loading.style.display = 'none';
    container.innerHTML = `<div class="ai-insight-card">Connection error: ${escapeHtml(e.message)}</div>`;
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
