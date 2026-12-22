/**
 * /modale/CalendarEntryDialogs.js
 * Dialoge für Meetings und Tag-Infos (DayMarkers) — aus dem früheren Year Calendar nach Services
 * umgezogen (29.09.2026).
 *
 *  openMeetingDialog(meeting|null, { meId, onSaved, kind })
 *    kind 'event' (seit 30.09.2026): Mitarbeiter unterwegs (z. B. NPM Convention), auch mehrtägig (EndDay).
 *    Neue Meetings gehören dem, der sie anlegt (Owner); „Shared with" über den Share-Picker.
 *    Serientermine (TemplateID, Settings → Recurring Services): Teilen ist gesperrt, Löschen blendet
 *    nur diesen Tag aus (Skipped) — sonst legte die Serie ihn wieder an.
 *  openDayMarkerDialog(marker|null, { onSaved })
 *    Tag-Info wie „Office Closed" (Admin), gilt für jeden Tag, auch ohne Messe.
 */
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import { attachUsDateInput, attachUsTimeInput } from '/src/core/us-datetime.js';
import { modalManager } from '/src/components/modal-manager.js';
import { loadShareOptions, renderSharePicker, readSharePicker } from '/src/core/share-picker.js';

function ensureStyles() {
    if (document.getElementById('cal-entry-dialog-css')) return;
    const v = document.querySelector('meta[name="app-version"]')?.content || '';
    const link = Object.assign(document.createElement('link'), {
        id: 'cal-entry-dialog-css', rel: 'stylesheet', href: `/modale/styles/calendar-entry-dialogs.css${v ? `?v=${v}` : ''}`,
    });
    document.head.appendChild(link);
}
// Schon beim Laden des Moduls holen — sonst ist das Stylesheet beim ERSTEN Öffnen noch nicht da,
// der Modal-Manager positioniert ein ungestyltes Element und man sieht nur die Abdunklung.
ensureStyles();

async function send(table, id, method, fields) {
    const url = `/api/db-proxy.php?table=${table}${id ? `&id=${id}` : ''}`;
    const res = await fetch(url, {
        method, credentials: 'same-origin',
        ...(fields ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) } : {}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

function openShell(html) {
    ensureStyles();
    const back = document.createElement('div');
    back.className = 'cal-dialog-backdrop';
    // Tragende Styles inline (unabhängig davon, ob das Stylesheet schon geladen ist)
    back.style.cssText = 'position:fixed;inset:0;z-index:1400;display:flex;align-items:center;justify-content:center;padding:20px;';
    back.innerHTML = `<div class="cal-dialog" style="width:460px;max-width:100%;background:var(--color-bg-elevated,#fff);">${html}</div>`;
    document.body.appendChild(back);
    const close = () => modalManager.close(back);
    modalManager.open(back, { closeOnEsc: true, closeOnBackdrop: false, onClose: () => back.remove() });
    back.addEventListener('click', e => { if (e.target === back) close(); });
    return { back, close };
}

export async function openMeetingDialog(meeting = null, { meId = '', onSaved, kind = '' } = {}) {
    const shareOpts = await loadShareOptions().catch(() => ({ people: [], groups: [] }));
    // Event (seit 30.09.2026): Mitarbeiter sind unterwegs, z. B. NPM Convention — auch mehrtägig
    let isEvent = (meeting ? meeting.kind : kind) === 'event';
    const recurring = !!meeting?.templateId;
    const { back, close } = openShell(`
        <div class="cal-dialog-hd" id="calmHd"></div>
        ${recurring ? '' : `<div class="cal-kind" role="radiogroup">
            <label><input type="radio" name="calmKind" value=""${isEvent ? '' : ' checked'}> Meeting</label>
            <label><input type="radio" name="calmKind" value="event"${isEvent ? ' checked' : ''}> Event (staff away, can span days)</label>
        </div>`}
        <label class="cal-field"><span>Title</span><input type="text" id="calmTitle" value="${escapeHtml(meeting?.title || '')}"></label>
        <div class="cal-field-row">
            <label class="cal-field"><span id="calmDayLbl">Date</span><input type="text" id="calmDay"></label>
            <label class="cal-field cal-event-only"><span>Last day (optional)</span><input type="text" id="calmEndDay"></label>
        </div>
        <div class="cal-field-row">
            <label class="cal-field"><span>From (optional)</span><input type="text" id="calmTime"></label>
            <label class="cal-field"><span>Until (optional)</span><input type="text" id="calmEndTime"></label>
        </div>
        <label class="cal-field"><span id="calmNoteLbl">Note</span><input type="text" id="calmNote" value="${escapeHtml(meeting?.note || '')}"></label>
        <label class="cal-check"><input type="checkbox" id="calmPending"${meeting?.pending ? ' checked' : ''}> Pending — not confirmed yet</label>
        <div class="cal-field" id="calmShare"></div>
        <div class="cal-dialog-ft">
            ${meeting ? '<button type="button" class="btn btn-danger" id="calmDelete">Delete</button>' : '<span></span>'}
            <div><button type="button" class="btn btn-secondary" id="calmCancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="calmSave">Save</button></div>
        </div>`);
    const noun = () => (isEvent ? 'Event' : 'Meeting');
    const applyKind = () => {
        back.querySelector('#calmHd').textContent = `${isEvent ? '📍' : '🗓'} ${meeting ? 'Edit' : 'Add'} ${noun()}`;
        back.querySelectorAll('.cal-event-only').forEach(el => { el.hidden = !isEvent; });
        back.querySelector('#calmDayLbl').textContent = isEvent ? 'First day' : 'Date';
        back.querySelector('#calmNoteLbl').textContent = isEvent ? 'Where / note' : 'Note';
        back.querySelector('#calmTitle').placeholder = isEvent ? 'e.g. NPM Convention' : 'e.g. Bulletin Review';
    };
    back.querySelectorAll('input[name="calmKind"]').forEach(r => r.addEventListener('change', () => { isEvent = r.value === 'event' && r.checked; applyKind(); }));
    applyKind();
    // „Shared with" (beim Event = wer hinfährt): Serientermine teilen, wie die Serie es festlegt (Settings → Recurring Services)
    renderSharePicker(back.querySelector('#calmShare'), shareOpts, meeting?.sharedWith || '', {
        meId, disabled: recurring,
        hint: recurring ? 'Recurring meeting — who sees it is set in Settings → Recurring Services.' : '',
    });
    const dayCtrl = attachUsDateInput(back.querySelector('#calmDay'), { initial: meeting?.day || '' });
    const endDayCtrl = attachUsDateInput(back.querySelector('#calmEndDay'), { initial: meeting?.endDay || '' });
    const timeCtrl = attachUsTimeInput(back.querySelector('#calmTime'), { initial: meeting?.time || '' });
    const endTimeCtrl = attachUsTimeInput(back.querySelector('#calmEndTime'), { initial: meeting?.endTime || '' });
    back.querySelector('#calmCancel').onclick = close;
    back.querySelector('#calmSave').onclick = async () => {
        const title = back.querySelector('#calmTitle').value.trim();
        const day = dayCtrl.getValue();
        let endDay = isEvent ? endDayCtrl.getValue() : '';
        const time = timeCtrl.getValue();
        const endTime = endTimeCtrl.getValue();
        if (!title || !day) { notify.warning('Title and date required'); return; }
        if (endDay && endDay < day) { notify.warning('The last day is before the first day'); return; }
        if (endDay === day) endDay = '';
        if (endTime && !time) { notify.warning('Please enter a start time too'); return; }
        if (endTime && !endDay && endTime <= time) { notify.warning('The end time must be after the start time'); return; }
        const fields = { Title: title, Day: day, EndDay: endDay || null, Time: time, EndTime: endTime || null,
                         Note: back.querySelector('#calmNote').value.trim() || null,
                         Pending: back.querySelector('#calmPending').checked ? 1 : 0 };
        if (!recurring) {
            fields.Kind = isEvent ? 'event' : null;
            fields.SharedWith = readSharePicker(back.querySelector('#calmShare'));
        }
        if (!meeting) fields.Owner = Number(meId) || null;   // neuer Termin gehört dem, der ihn anlegt
        try {
            await send('Meetings', meeting?.id, meeting ? 'PUT' : 'POST', fields);
            close();
            notify.success(`${noun()} saved`);
            await onSaved?.();
        } catch (e) { logger.error('[Meeting] save failed', e); notify.error('Saving failed'); }
    };
    back.querySelector('#calmDelete')?.addEventListener('click', async () => {
        try {
            if (recurring) {
                if (!await confirm({ message: 'Delete this meeting?', details: 'Only this date — the recurring meeting itself is managed in Settings → Recurring Services.', danger: true })) return;
                await send('Meetings', meeting.id, 'PUT', { Skipped: true });
            } else {
                if (!await confirm({ message: `Delete this ${noun().toLowerCase()}?`, danger: true })) return;
                await send('Meetings', meeting.id, 'DELETE');
            }
            close();
            notify.success(`${noun()} deleted`);
            await onSaved?.();
        } catch (e) { logger.error('[Meeting] delete failed', e); notify.error('Deleting failed'); }
    });
    setTimeout(() => back.querySelector('#calmTitle')?.focus(), 50);
}

export function openDayMarkerDialog(marker = null, { onSaved } = {}) {
    const { back, close } = openShell(`
        <div class="cal-dialog-hd">📌 ${marker ? 'Edit' : 'Add'} Day Info</div>
        <div class="cal-field-row">
            <label class="cal-field"><span>Date</span><input type="text" id="caldDay"></label>
            <label class="cal-field"><span>Banner text (e.g. "Office Closed")</span><input type="text" id="caldLabel" value="${escapeHtml(marker?.label || '')}"></label>
        </div>
        <label class="cal-field"><span>Note (optional)</span><input type="text" id="caldNote" value="${escapeHtml(marker?.note || '')}"></label>
        <div class="cal-dialog-ft">
            ${marker ? '<button type="button" class="btn btn-danger" id="caldDelete">Delete</button>' : '<span></span>'}
            <div><button type="button" class="btn btn-secondary" id="caldCancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="caldSave">Save</button></div>
        </div>`);
    const dayCtrl = attachUsDateInput(back.querySelector('#caldDay'), { initial: marker?.day || '' });
    back.querySelector('#caldCancel').onclick = close;
    back.querySelector('#caldSave').onclick = async () => {
        const day = dayCtrl.getValue();
        const label = back.querySelector('#caldLabel').value.trim();
        const note = back.querySelector('#caldNote').value.trim();
        if (!day) { notify.warning('Date required'); return; }
        if (!label) { notify.warning('Banner text required'); return; }
        try {
            await send('DayMarkers', marker?.id, marker ? 'PUT' : 'POST', { Day: day, Label: label, Note: note || null });
            close();
            notify.success('Day info saved');
            await onSaved?.();
        } catch (e) { logger.error('[DayMarker] save failed', e); notify.error('Saving failed'); }
    };
    back.querySelector('#caldDelete')?.addEventListener('click', async () => {
        if (!await confirm({ message: 'Delete this day info?', danger: true })) return;
        try {
            await send('DayMarkers', marker.id, 'DELETE');
            close();
            notify.success('Day info deleted');
            await onSaved?.();
        } catch (e) { logger.error('[DayMarker] delete failed', e); notify.error('Deleting failed'); }
    });
    setTimeout(() => back.querySelector('#caldDay')?.focus(), 50);
}
