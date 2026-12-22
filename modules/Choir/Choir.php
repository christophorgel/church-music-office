<?php
/**
 * /modules/Choir/Choir.php
 * Choir Management Module - Manage choirs, members, and substitutes
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
?>
<div id="choir-module" class="module-container">
    <!-- Content (Header/Navigation = Chorname-Dropdown, pro Ansicht gerendert) -->
    <div class="choir-content" id="choirContent">
        <div class="empty-state">
            <div class="empty-icon">&#127925;</div>
            <h3>Select a Choir</h3>
            <p>Choose a choir or group to view and manage its members.</p>
        </div>
    </div>
</div>

<!-- Add/Edit Choir Modal -->
<dialog id="choirDialog" class="choir-modal">
    <div class="choir-modal-content">
        <!-- Dynamic Header with Color -->
        <div class="choir-modal-header" id="choirModalHeader">
            <div class="choir-modal-icon">&#127925;</div>
            <div class="choir-modal-title-wrap">
                <h2 id="choirDialogTitle">New Choir</h2>
            </div>
            <button type="button" class="choir-modal-close" onclick="this.closest('dialog').close()">&times;</button>
        </div>

        <div class="choir-modal-body">
            <!-- Row 1: Name + Color -->
            <div class="form-row-compact">
                <div class="form-group flex-grow">
                    <label class="form-label">Name</label>
                    <input type="text" id="choirName" class="form-input" placeholder="e.g., Main Choir, Schola, Parish Ensemble">
                </div>
                <!-- Choir oder Ensemble (Choirs.GroupType, Migration 174) -->
                <div class="form-group">
                    <label class="form-label" for="choirGroupType">Type</label>
                    <select id="choirGroupType" class="form-input">
                        <option value="choir">Choir</option>
                        <option value="ensemble">Ensemble</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">Color</label>
                    <div class="color-picker-wrap">
                        <input type="color" id="choirColor" class="color-picker" value="#CC9500">
                        <span class="color-value" id="choirColorValue">#CC9500</span>
                    </div>
                </div>
            </div>

            <!-- Row 2: Description -->
            <div class="form-group">
                <label class="form-label">Description <span class="optional">(optional)</span></label>
                <input type="text" id="choirDescription" class="form-input" placeholder="Brief description...">
            </div>

            <!-- Chorleitung (nur Admin; bezahlt über Timesheets, api/timesheets.php) -->
            <div class="choir-staff-section" id="choirStaffSection" hidden>
                <div class="choir-modal-divider"></div>
                <label class="form-label">Choir leadership <span class="optional">(paid via Timesheets)</span></label>
                <div id="choirStaffList" class="choir-staff-list"></div>
                <button type="button" class="btn btn-secondary btn-sm" id="btnAddChoirStaff">+ Add person</button>
                <p class="choir-staff-hint">Every rehearsal and service of this choir goes on their timesheet (rehearsal start to end plus these extra minutes), except cancelled rehearsals and approved absences. Empty = standard times (Settings → Payroll &amp; Timesheets).</p>
            </div>

            <div class="choir-modal-divider"></div>

            <!-- Schedule Grid: Rehearsal + Service mit ausgerichteten Spalten -->
            <div class="schedule-grid">
                <div class="schedule-row">
                    <div class="form-group">
                        <label class="form-label">Rehearsal</label>
                        <div class="toggle-buttons">
                            <label class="toggle-btn">
                                <input type="radio" name="rehearsalType" value="weekly" checked>
                                <span>Weekly</span>
                            </label>
                            <label class="toggle-btn">
                                <input type="radio" name="rehearsalType" value="ondemand">
                                <span>On Demand</span>
                            </label>
                        </div>
                    </div>
                    <div class="form-group" id="rehearsalDayGroup">
                        <label class="form-label">Day</label>
                        <select id="choirRehearsalDay" class="form-input">
                            <option value="">Select...</option>
                            <option value="0">Sunday</option>
                            <option value="1">Monday</option>
                            <option value="2">Tuesday</option>
                            <option value="3">Wednesday</option>
                            <option value="4">Thursday</option>
                            <option value="5">Friday</option>
                            <option value="6">Saturday</option>
                        </select>
                    </div>
                    <div class="form-group" id="rehearsalTimeGroup">
                        <label class="form-label">Time</label>
                        <input type="text" id="choirRehearsalTime" class="form-input">
                    </div>
                    <div class="form-group" id="rehearsalDurationGroup">
                        <label class="form-label">Length</label>
                        <select id="choirRehearsalDuration" class="form-input">
                            <option value="">—</option>
                            <?php for ($m = 30; $m <= 240; $m += 15): ?>
                            <option value="<?= $m ?>"><?= intdiv($m, 60) ?>:<?= sprintf('%02d', $m % 60) ?> h</option>
                            <?php endfor; ?>
                        </select>
                    </div>
                </div>
                <div class="schedule-row">
                    <div class="form-group">
                        <label class="form-label">Service</label>
                        <select id="choirServiceFrequency" class="form-input">
                            <option value="">Every Week</option>
                            <option value="1">1st of Month</option>
                            <option value="2">2nd of Month</option>
                            <option value="3">3rd of Month</option>
                            <option value="4">4th of Month</option>
                            <option value="ondemand">On Demand</option>
                        </select>
                    </div>
                    <div class="form-group" id="serviceDayGroup">
                        <label class="form-label">Day</label>
                        <select id="choirServiceDay" class="form-input">
                            <option value="">Select...</option>
                            <option value="0">Sunday</option>
                            <option value="1">Monday</option>
                            <option value="2">Tuesday</option>
                            <option value="3">Wednesday</option>
                            <option value="4">Thursday</option>
                            <option value="5">Friday</option>
                            <option value="6">Saturday</option>
                        </select>
                    </div>
                    <div class="form-group" id="serviceTimeGroup">
                        <label class="form-label">Time</label>
                        <input type="text" id="choirServiceTime" class="form-input">
                    </div>
                    <div class="form-group" id="warmUpTimeGroup">
                        <label class="form-label">Warm-Up</label>
                        <input type="text" id="choirWarmUpTime" class="form-input">
                    </div>
                </div>
                <!-- Ort des Einsingens (Choirs.WarmUpLocation/-Exceptions, Migration 168) -->
                <div class="form-group" id="warmUpLocationGroup" style="margin-top:10px;grid-column:1/-1;width:100%">
                    <label class="form-label" for="choirWarmUpLocation">Warm-up location</label>
                    <input type="text" id="choirWarmUpLocation" class="form-input" maxlength="100" placeholder="e.g. Choir Room (empty = where the service is)">
                    <label class="form-label" for="choirWarmUpExceptions" style="margin-top:8px">Location exceptions <span style="font-weight:400;text-transform:none">— one line per day, e.g. 11/15/2026 = Church</span></label>
                    <textarea id="choirWarmUpExceptions" class="form-input" rows="4" style="font-family:inherit;resize:vertical;height:auto;min-height:100px" placeholder="11/15/2026 = Church"></textarea>
                </div>
            </div>

            <div class="choir-modal-divider"></div>

            <!-- Row 5: Season -->
            <div class="form-row-3col">
                <div class="form-group">
                    <label class="form-label">Season <span class="badge-small">Plan Generator</span></label>
                    <label class="checkbox-item" style="margin-top: 4px;">
                        <input type="checkbox" id="choirIgnoreSeason">
                        No Season (year-round)
                    </label>
                    <label class="checkbox-item" style="margin-top: 4px;">
                        <input type="checkbox" id="choirShowInYearCal">
                        Selectable for services
                    </label>
                    <label class="checkbox-item" style="margin-top: 4px;" title="Members get a personal practice link (scores, recordings, videos) — shows the Practice button on the choir page">
                        <input type="checkbox" id="choirPracticePage">
                        Practice page for members
                    </label>
                </div>
                <div class="form-group" id="seasonStartGroup">
                    <label class="form-label">Start</label>
                    <input type="text" id="choirSeasonStart" class="form-input">
                </div>
                <div class="form-group" id="seasonEndGroup">
                    <label class="form-label">End</label>
                    <input type="text" id="choirSeasonEnd" class="form-input">
                </div>
            </div>

            <!-- Row 6: Bezahlung der Mitglieder mit „Paid – ensemble rate" (und ihrer Aushilfen) -->
            <div class="form-row-3col">
                <div class="form-group">
                    <label class="form-label" for="choirPayRate">Pay per service ($) <span class="badge-small">Paid members</span></label>
                    <input type="number" id="choirPayRate" class="form-input" min="0" step="0.01" placeholder="from pay code">
                </div>
                <div class="form-group">
                    <label class="form-label" for="choirPayAcct">Account (check request)</label>
                    <select id="choirPayAcct" class="form-input"><option value="">—</option></select>
                </div>
                <div class="form-group">
                    <label class="form-label" for="choirPayClass">Class (check request)</label>
                    <input type="text" id="choirPayClass" class="form-input" maxlength="100" placeholder="optional">
                </div>
            </div>

            <!-- Was in die Choir-Mappe (PDF for Musicians / Generate PDFs) kommt, je Chor (src/core/choir-pdf-settings.js) -->
            <div class="form-group choir-pdf-switches">
                <label class="form-label">Choir PDF: printed for this group <span class="badge-small">Cantor &amp; Organist PDFs always contain everything</span></label>
                <div class="choir-pdf-grid">
                    <label class="checkbox-label"><input type="checkbox" id="choirPdf_acclamations"> Acclamations <small>(Kyrie, Gloria, Holy, Mystery, Amen, Lamb of God)</small></label>
                    <label class="checkbox-label"><input type="checkbox" id="choirPdf_choir_piece"> Choir piece <small>(Offertory)</small></label>
                    <label class="checkbox-label"><input type="checkbox" id="choirPdf_children_dismissal"> Children&rsquo;s dismissal</label>
                    <label class="checkbox-label"><input type="checkbox" id="choirPdf_ocia_dismissal"> OCIA dismissal</label>
                </div>
            </div>
            <style>.choir-pdf-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px}.choir-pdf-grid small{color:#6b7280}</style>
        </div>

        <div class="choir-modal-footer">
            <button type="button" class="btn btn-danger" id="btnDeleteChoir" style="display:none; margin-right:auto;">Delete</button>
            <button type="button" class="btn btn-secondary" onclick="this.closest('dialog').close()">Cancel</button>
            <button type="button" class="btn btn-primary" id="btnSaveChoir">Save Choir</button>
        </div>
    </div>
</dialog>

<!-- Add Members Modal -->
<dialog id="memberDialog" class="standard-modal">
    <div class="modal-content">
        <div class="modal-header">
            <h2 id="memberDialogTitle">Add Members</h2>
            <button type="button" class="close-x" onclick="this.closest('dialog').close()">&times;</button>
        </div>
        <div class="modal-body" style="padding:0;">
            <div class="member-search-wrap">
                <input type="text" id="memberSearchInput" class="member-search-input" placeholder="Search..." autocomplete="off">
            </div>
            <div id="memberChecklist" class="member-checklist"></div>
            <div id="memberCreateNew" class="member-create-new" hidden></div>
        </div>
        <div class="modal-footer">
            <span class="member-select-count" id="memberSelectCount">0 selected</span>
            <button type="button" class="btn btn-secondary" onclick="this.closest('dialog').close()">Cancel</button>
            <button type="button" class="btn btn-primary" id="btnSaveMembers" disabled>Add</button>
        </div>
    </div>
</dialog>

<!-- New User (created inline from Add Members) Modal -->
<dialog id="newUserDialog" class="choir-modal">
    <div class="choir-modal-content">
        <div class="choir-modal-header substitute-header">
            <div class="choir-modal-icon">&#128100;</div>
            <div class="choir-modal-title-wrap">
                <h2>New Member</h2>
            </div>
            <button type="button" class="choir-modal-close" onclick="this.closest('dialog').close()">&times;</button>
        </div>

        <div class="choir-modal-body">
            <div class="form-row-compact">
                <div class="form-group flex-grow">
                    <label class="form-label">First Name</label>
                    <input type="text" id="newUserFirstName" class="form-input" placeholder="First name">
                </div>
                <div class="form-group flex-grow">
                    <label class="form-label">Last Name</label>
                    <input type="text" id="newUserLastName" class="form-input" placeholder="Last name">
                </div>
            </div>

            <div class="choir-modal-divider"></div>

            <div class="form-row-compact">
                <div class="form-group flex-grow">
                    <label class="form-label">Email</label>
                    <input type="email" id="newUserEmail" class="form-input" placeholder="email@example.com">
                </div>
                <div class="form-group">
                    <label class="form-label">Phone</label>
                    <input type="tel" id="newUserPhone" class="form-input" placeholder="(512) 555-1234">
                </div>
            </div>

            <div class="choir-modal-divider"></div>

            <div class="form-group">
                <label class="form-label">Voice</label>
                <div class="voice-toggle-buttons" id="newUserVoiceButtons">
                    <label class="voice-toggle-btn" data-voice="Soprano" style="--voice-color: #ec4899">
                        <input type="radio" name="newUserVoicePart" value="Soprano">
                        <span>Soprano</span>
                    </label>
                    <label class="voice-toggle-btn" data-voice="Alto" style="--voice-color: #8b5cf6">
                        <input type="radio" name="newUserVoicePart" value="Alto">
                        <span>Alto</span>
                    </label>
                    <label class="voice-toggle-btn" data-voice="Tenor" style="--voice-color: #3b82f6">
                        <input type="radio" name="newUserVoicePart" value="Tenor">
                        <span>Tenor</span>
                    </label>
                    <label class="voice-toggle-btn" data-voice="Bass" style="--voice-color: #059669">
                        <input type="radio" name="newUserVoicePart" value="Bass">
                        <span>Bass</span>
                    </label>
                </div>
            </div>
        </div>

        <div class="choir-modal-footer">
            <button type="button" class="btn btn-secondary" onclick="this.closest('dialog').close()">Cancel</button>
            <button type="button" class="btn btn-primary" id="btnSaveNewUser">Create &amp; Add to Choir</button>
        </div>
    </div>
</dialog>

<!-- Add/Edit Substitute Modal -->
<dialog id="substituteDialog" class="choir-modal">
    <div class="choir-modal-content">
        <!-- Dynamic Header -->
        <div class="choir-modal-header substitute-header" id="substituteModalHeader">
            <div class="choir-modal-icon">&#127908;</div>
            <div class="choir-modal-title-wrap">
                <h2 id="substituteDialogTitle">New Substitute</h2>
            </div>
            <button type="button" class="choir-modal-close" onclick="this.closest('dialog').close()">&times;</button>
        </div>

        <div class="choir-modal-body">
            <!-- Row 1: Name -->
            <div class="form-row-compact">
                <div class="form-group flex-grow">
                    <label class="form-label">First Name</label>
                    <input type="text" id="subFirstName" class="form-input" placeholder="First name">
                </div>
                <div class="form-group flex-grow">
                    <label class="form-label">Last Name</label>
                    <input type="text" id="subLastName" class="form-input" placeholder="Last name">
                </div>
            </div>

            <div class="choir-modal-divider"></div>

            <!-- Row 2: Contact -->
            <div class="form-row-compact">
                <div class="form-group flex-grow">
                    <label class="form-label">Email</label>
                    <input type="email" id="subEmail" class="form-input" placeholder="email@example.com">
                </div>
                <div class="form-group">
                    <label class="form-label">Phone</label>
                    <input type="tel" id="subPhone" class="form-input" placeholder="(512) 555-1234">
                </div>
            </div>

            <div class="choir-modal-divider"></div>

            <!-- Row 3: Voice + Fee -->
            <div class="form-row-compact">
                <div class="form-group">
                    <label class="form-label">Voice</label>
                    <div class="voice-toggle-buttons" id="subVoiceButtons">
                        <label class="voice-toggle-btn" data-voice="Soprano" style="--voice-color: #ec4899">
                            <input type="radio" name="subVoicePart" value="Soprano">
                            <span>Soprano</span>
                        </label>
                        <label class="voice-toggle-btn" data-voice="Alto" style="--voice-color: #8b5cf6">
                            <input type="radio" name="subVoicePart" value="Alto">
                            <span>Alto</span>
                        </label>
                        <label class="voice-toggle-btn" data-voice="Tenor" style="--voice-color: #3b82f6">
                            <input type="radio" name="subVoicePart" value="Tenor">
                            <span>Tenor</span>
                        </label>
                        <label class="voice-toggle-btn" data-voice="Bass" style="--voice-color: #059669">
                            <input type="radio" name="subVoicePart" value="Bass">
                            <span>Bass</span>
                        </label>
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">Fee per Service</label>
                    <div class="input-with-prefix">
                        <span class="input-prefix">$</span>
                        <input type="number" id="subFee" class="form-input" placeholder="0.00" step="0.01" min="0">
                    </div>
                </div>
            </div>

            <div class="choir-modal-divider"></div>

            <!-- Row 4: Notes -->
            <div class="form-group">
                <label class="form-label">Notes <span class="optional">(optional)</span></label>
                <textarea id="subNotes" class="form-input" rows="2" placeholder="Availability, special skills, etc."></textarea>
            </div>
            <div class="form-group" style="margin-top:14px;">
                <label class="form-label">Suggested by <span class="optional">(optional)</span></label>
                <input type="text" id="subSuggestedBy" class="form-input" maxlength="80" placeholder="e.g. Elizabeth Rigby Jones">
            </div>
            <div class="form-group">
                <label class="form-label">Other church <span class="optional">(sings or works there — no effect on pay)</span></label>
                <input type="text" id="subOtherChurch" class="form-input" maxlength="120" placeholder="e.g. St. Kilian — or just: Other church">
            </div>
        </div>

        <div class="choir-modal-footer">
            <button type="button" class="btn btn-secondary" onclick="this.closest('dialog').close()">Cancel</button>
            <button type="button" class="btn btn-primary" id="btnSaveSubstitute">Save Substitute</button>
        </div>
    </div>
</dialog>

<!-- Email Modal placeholder - uses existing /modale/Email.js -->

<!-- Mitglieder-Fenster: ein Klick auf eine Mitgliedskarte. Enthält das vollständige
     Benutzer-Formular aus /modale/UserEditForm.js — dieselben Felder wie unter
     Settings → Users, dazu Stimmlage und Gruppen. Nur Admins dürfen speichern. -->
<dialog id="memberInfoDialog" class="choir-modal">
    <div class="choir-modal-content">
        <div class="choir-modal-header">
            <div class="choir-modal-icon">&#128100;</div>
            <div class="choir-modal-title-wrap">
                <h2 id="memberInfoTitle">Member</h2>
                <p class="member-info-sub" id="memberInfoSub"></p>
            </div>
            <button type="button" class="choir-modal-close" onclick="this.closest('dialog').close()">&times;</button>
        </div>
        <div class="choir-modal-body" id="memberInfoBody"></div>
        <div class="choir-modal-footer">
            <button type="button" class="btn btn-secondary" onclick="this.closest('dialog').close()">Close</button>
            <button type="button" class="btn btn-primary" id="btnSaveMemberInfo" hidden>Save</button>
        </div>
    </div>
</dialog>
