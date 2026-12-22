<?php
/**
 * /modules/Settings/Trips/Trips.php
 * Trips (seit 10.11.2026) — Fortbildungsreisen und Konferenzen: Kosten erfassen, Belege hochladen,
 * Summen (bezahlt von mir / von der Pfarrei / erstattet / offen) und per Knopf einen Check Request
 * mit allen offenen eigenen Auslagen samt Belegen anlegen (weiter in Check Requests).
 * Daten: api/trips.php. Logik: Trips.js. Optik: Trips.css.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
?>
<div id="trips-module" class="module-container">
    <div class="trp-layout">
        <aside class="trp-sidebar">
            <button type="button" class="btn btn-primary trp-new" id="trpNewBtn">+ New trip</button>
            <div class="trp-side-label">Upcoming &amp; current</div>
            <div id="trpListUpcoming" class="trp-list"></div>
            <div class="trp-side-label">Past</div>
            <div id="trpListPast" class="trp-list"></div>
        </aside>

        <section class="trp-main" id="trpMain">
            <div class="trp-empty">Loading…</div>
        </section>
    </div>

    <!-- Reise anlegen/bearbeiten -->
    <div id="trpTripModal" class="trp-overlay" hidden>
        <div class="trp-modal" role="dialog" aria-modal="true">
            <div class="trp-modal-hd"><span id="trpTripModalTitle">New trip</span><button type="button" class="trp-modal-close" data-close="trip" title="Close">&times;</button></div>
            <div class="trp-modal-bd">
                <div class="trp-grid">
                    <label class="trp-f trp-span2">Title *<input type="text" id="trpfTitle" placeholder="e.g., OHS Convention 2027"></label>
                    <label class="trp-f trp-span2">Location<input type="text" id="trpfLocation" placeholder="City, State"></label>
                    <label class="trp-f">From<input type="date" id="trpfStart"></label>
                    <label class="trp-f">To<input type="date" id="trpfEnd"></label>
                    <label class="trp-f">Approved budget ($)<input type="text" id="trpfBudget" inputmode="decimal" placeholder="optional"></label>
                    <label class="trp-f">Budget line<select id="trpfLine"></select></label>
                    <label class="trp-f trp-span2">Purpose / what you will learn<textarea id="trpfPurpose" rows="3" placeholder="Why the trip serves the music ministry…"></textarea></label>
                    <label class="trp-f trp-span2">Notes (private)<textarea id="trpfNotes" rows="2"></textarea></label>
                </div>
            </div>
            <div class="trp-modal-ft">
                <button type="button" id="trpfDelete" class="btn btn-danger" hidden>Delete trip</button>
                <span class="trp-spacer"></span>
                <button type="button" class="btn btn-secondary" data-close="trip">Cancel</button>
                <button type="button" id="trpfSave" class="btn btn-primary">Save</button>
            </div>
        </div>
    </div>

    <!-- Ausgabe anlegen/bearbeiten -->
    <div id="trpExpModal" class="trp-overlay" hidden>
        <div class="trp-modal trp-modal--narrow" role="dialog" aria-modal="true">
            <div class="trp-modal-hd"><span id="trpExpModalTitle">New expense</span><button type="button" class="trp-modal-close" data-close="exp" title="Close">&times;</button></div>
            <div class="trp-modal-bd">
                <div class="trp-grid">
                    <label class="trp-f">Date *<input type="date" id="trpeDate"></label>
                    <label class="trp-f">Amount ($) *<input type="text" id="trpeAmount" inputmode="decimal" placeholder="0.00"></label>
                    <label class="trp-f">Category<select id="trpeCategory"></select></label>
                    <label class="trp-f">Paid by<select id="trpePaidBy"></select></label>
                    <label class="trp-f trp-span2">Vendor *<input type="text" id="trpeVendor" placeholder="e.g., Delta, Marriott, OHS"></label>
                    <label class="trp-f trp-span2">Description<input type="text" id="trpeDesc" placeholder="e.g., Round trip LAX–BOS"></label>
                </div>
                <div id="trpeReceiptsBox" class="trp-receipts-box" hidden>
                    <div class="trp-receipts-label">Receipts</div>
                    <div id="trpeReceipts" class="trp-chips"></div>
                    <div class="trp-drop" id="trpeDrop">Drop receipts here or <button type="button" class="trp-link" id="trpeUploadBtn">choose files</button> (PDF or image, max. 8 MB)</div>
                    <input type="file" id="trpeFile" accept="application/pdf,image/*" multiple hidden>
                </div>
                <div id="trpeLocked" class="trp-note" hidden></div>
            </div>
            <div class="trp-modal-ft">
                <button type="button" id="trpeDelete" class="btn btn-danger" hidden>Delete</button>
                <span class="trp-spacer"></span>
                <button type="button" class="btn btn-secondary" data-close="exp">Cancel</button>
                <button type="button" id="trpeSaveNew" class="btn btn-secondary">Save &amp; add another</button>
                <button type="button" id="trpeSave" class="btn btn-primary">Save</button>
            </div>
        </div>
    </div>
</div>
