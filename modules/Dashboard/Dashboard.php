<?php
/**
 * /modules/Dashboard/Dashboard.php
 * User Dashboard Module
 * 
 * Nutzt zentralen moduleLoader für Ladeübergänge
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
require_once __DIR__ . '/../../api/env-loader.php';
$CAL_NAME = htmlspecialchars(church_identity()['short'], ENT_QUOTES);   // Kalendername in der Abo-Anleitung
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
?>

<main class="module-container">
  <div class="dashboard-shell">

    <div class="dashboard-header">
      <div class="dashboard-title">
        <h1 id="headerName">Loading...</h1>
        <div class="subtitle" id="headerSubtitle">Dashboard</div>
      </div>
      <button id="editProfileBtn" class="btn primary" type="button">Edit Profile</button>
    </div>

    <section class="profile-card">
      <div class="profile-top">
        <div class="avatar" id="profileAvatar">?</div>
        <div>
          <div class="profile-name" id="profileFullName">Loading...</div>
          <div class="subtitle" id="profileEmail">—</div>
        </div>
      </div>

      <div class="profile-kpis">
        <div class="kpi" id="kpiChoirBlock">
          <div class="kpi-label">Choir Duties</div>
          <div class="kpi-value" id="kpiChoir">0</div>
        </div>
        <div class="kpi" id="kpiCantorBlock">
          <div class="kpi-label">Cantor Duties</div>
          <div class="kpi-value" id="kpiCantor">0</div>
        </div>
      </div>
    </section>

    <section class="calendar-card" id="calendarCard">
      <div class="calendar-card-header" id="calendarCardHeader">
        <div class="calendar-card-header-left">
          <div class="calendar-card-icon">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
              <line x1="16" y1="2" x2="16" y2="6"></line>
              <line x1="8" y1="2" x2="8" y2="6"></line>
              <line x1="3" y1="10" x2="21" y2="10"></line>
            </svg>
          </div>
          <div>
            <h3>Calendar Subscription</h3>
            <span class="calendar-synced-badge" id="calendarSyncedBadge" hidden>Synced</span>
          </div>
        </div>
        <svg class="calendar-chevron" id="calendarChevron" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
      </div>
      <div class="calendar-card-body" id="calendarCardBody">
        <!-- State 1: No token -->
        <div id="calendarSetup" class="calendar-setup-row" hidden>
          <p class="calendar-desc">Sync your service schedule to Google Calendar, Apple Calendar or Outlook.</p>
          <button class="btn primary" id="btnEnableCalendar" type="button">Enable Calendar Sync</button>
        </div>
        <!-- State 2: Token exists -->
        <div id="calendarActive" hidden>
          <p class="calendar-desc">Your calendar syncs automatically every 12-24 hours.</p>
          <div class="calendar-url-row">
            <input type="text" id="calendarUrl" readonly class="calendar-url-input">
            <button class="btn primary" id="btnCopyCalUrl" type="button">Copy</button>
          </div>

          <div class="calendar-tabs">
            <button class="calendar-tab active" data-tab="google">Google Calendar</button>
            <button class="calendar-tab" data-tab="apple">Apple Calendar</button>
          </div>

          <div class="calendar-tab-content" id="tabGoogle">
            <div class="calendar-instructions">
              <div class="calendar-step"><span class="step-num">1</span> Copy the link above</div>
              <div class="calendar-step"><span class="step-num">2</span> Open <strong>Google Calendar</strong> in browser</div>
              <div class="calendar-step"><span class="step-num">3</span> Click <strong>+</strong> next to "Other calendars" &rarr; <strong>"From URL"</strong></div>
              <div class="calendar-step"><span class="step-num">4</span> Paste URL &rarr; click <strong>"Add calendar"</strong></div>
              <div class="calendar-step"><span class="step-num">5</span> Right-click the new calendar &rarr; rename to <strong>"<?= $CAL_NAME ?>"</strong></div>
              <div class="calendar-step"><span class="step-num">6</span> It can take <strong>up to 24 hours</strong> until Google first fetches and displays your events</div>
            </div>
          </div>

          <div class="calendar-tab-content" id="tabApple" hidden>
            <div class="calendar-instructions">
              <div class="calendar-step"><span class="step-num">1</span> Copy the link above</div>
              <div class="calendar-step"><span class="step-num">2</span> Open <strong>Calendar.app</strong> on your Mac</div>
              <div class="calendar-step"><span class="step-num">3</span> Menu: <strong>File</strong> &rarr; <strong>"New Calendar Subscription..."</strong></div>
              <div class="calendar-step"><span class="step-num">4</span> Paste URL &rarr; click <strong>"Subscribe"</strong></div>
              <div class="calendar-step"><span class="step-num">5</span> Set name to <strong>"<?= $CAL_NAME ?>"</strong>, Auto-refresh: <strong>Every hour</strong></div>
            </div>
          </div>

          <button class="btn-text" id="btnRegenerateCalendar" type="button">Regenerate link</button>
        </div>
      </div>
    </section>

    <section class="dashboard-grid">
      <div class="card" id="choirDutiesCard">
        <div class="card-hd">
          <div class="card-hd-left">
            <h2>🎵 Choir Duties</h2>
            <div class="card-subtitle">Next 5 duties</div>
          </div>
          <div class="card-hd-right">
            <button class="btn small ghost" type="button" id="btnChoirAll">View all (0)</button>
          </div>
        </div>
        <div class="card-bd" id="upcomingServices">
          <div class="service-item">
            <div>
              <div class="service-title">Loading...</div>
              <div class="service-sub">Please wait</div>
            </div>
            <span class="service-badge">…</span>
          </div>
        </div>
      </div>

      <div class="card" id="cantorDutiesCard">
        <div class="card-hd">
          <div class="card-hd-left">
            <h2>🎹 Cantor Duties</h2>
            <div class="card-subtitle">Next 5 duties</div>
          </div>
          <div class="card-hd-right">
            <button class="btn small ghost" type="button" id="btnCantorAll">View all (0)</button>
          </div>
        </div>
        <div class="card-bd" id="cantorAssignments">
          <div class="service-item">
            <div>
              <div class="service-title">Loading...</div>
              <div class="service-sub">Please wait</div>
            </div>
            <span class="service-badge">…</span>
          </div>
        </div>
      </div>

    </section>

  </div>
</main>

<!-- Backdrop für schönes, mittiges Modal -->
<div class="dash-backdrop" id="dashBackdrop" hidden></div>

<dialog id="editProfileDialog" class="dash-dialog">
  <form id="editProfileForm" method="dialog">
    <div class="dash-dialog-hd">
      <div class="dash-dialog-title">Edit Profile</div>
      <button class="icon-btn" type="button" id="dlgCloseBtn" aria-label="Close">×</button>
    </div>

    <div class="dash-dialog-bd">
      <div class="form-group profile-photo-group">
        <label>Profile Photo</label>
        <div class="profile-photo-row">
          <div class="avatar profile-photo-preview" id="profilePhotoPreview">?</div>
          <div class="profile-photo-actions">
            <label class="btn ghost small" for="profilePhotoInput">Choose Image</label>
            <input type="file" id="profilePhotoInput" accept="image/jpeg,image/png,image/webp,image/gif" hidden>
            <button type="button" class="btn-text" id="profilePhotoRemove">Remove</button>
            <div class="profile-photo-hint">JPEG, PNG or WebP · max. 8 MB</div>
          </div>
        </div>
      </div>

      <div class="form-group">
        <label for="birthdayInput">Birthday</label>
        <input type="text" id="birthdayInput" name="birthday">
      </div>

      <div class="form-group">
        <label for="phoneInput">Phone</label>
        <input type="tel" id="phoneInput" name="phone" placeholder="(512) 555-0123" autocomplete="tel">
      </div>

      <div class="form-group">
        <label for="addressInput">Address</label>
        <textarea id="addressInput" name="address" rows="3" placeholder="Enter your address"></textarea>
      </div>

      <div class="form-group">
        <label>Sending emails</label>
        <div id="googleSendingBox" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-height:32px;font-size:14px">…</div>
        <span class="profile-photo-hint">Emails you write in the app go out from your own Google account and appear in its “Sent” folder.</span>
      </div>

      <div class="form-group">
        <label for="signatureEditor">Email signature</label>
        <div id="signatureEditor" class="signature-editor" role="textbox" aria-multiline="true"></div>
        <div class="signature-tools">
          <label class="btn ghost small" for="signatureImageInput">Add image</label>
          <input type="file" id="signatureImageInput" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
          <span class="profile-photo-hint">Added to emails you write in the app. Copy your signature from Outlook and paste it here.</span>
        </div>
      </div>

      <div class="form-group">
        <label for="currentPasswordInput">Current Password</label>
        <input type="password" id="currentPasswordInput" name="currentPassword" autocomplete="current-password" placeholder="Only needed to change your password">
      </div>

      <div class="form-group">
        <label for="newPasswordInput">New Password</label>
        <input type="password" id="newPasswordInput" name="newPassword" data-min-length="<?= PASSWORD_MIN_LENGTH ?>" placeholder="Min. <?= PASSWORD_MIN_LENGTH ?> characters (leave blank to keep current)">
      </div>

      <div class="form-group">
        <label for="confirmPasswordInput">Confirm Password</label>
        <input type="password" id="confirmPasswordInput" name="confirmPassword" placeholder="Repeat password">
      </div>
    </div>

    <div class="dash-dialog-ft">
      <button type="button" id="cancelEditBtn" class="btn ghost">Cancel</button>
      <button type="submit" id="saveProfileBtn" class="btn primary">Save</button>
    </div>
  </form>
</dialog>

<!-- Toast removed - using central notification system -->