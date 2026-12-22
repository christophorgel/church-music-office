/**
 * /src/core/auth-service.js
 * Authentication Service - nutzt PHP Backend
 * 
 * Endpoints:
 * POST /api/login.php   - Login
 * GET  /api/session.php - Session prüfen
 * POST /api/logout.php  - Logout
 */

import { logger } from './logger.js';
import { eventBus, EVENTS } from './event-bus.js';
import { dataService } from './data-service.js';

class AuthService {
  constructor() {
    this.user = null;
    this.progressCallbacks = [];
    this.csrfToken = null;
    this.uploadAuthToken = null;
    this.wsToken = null;
  }

  // ============================================================
  // INIT - Session prüfen
  // ============================================================

  /**
   * Prüft ob gültige PHP Session existiert
   * @returns {Promise<boolean>} true wenn eingeloggt
   */
  async init() {
    logger.group('🔐 Auth Init');

    try {
      const response = await fetch('/api/session.php');
      const data = await response.json();

      // Version Info setzen (aus Settings-Tabelle)
      if (typeof window.setVersionInfo === 'function') {
        window.setVersionInfo(data.version, data.versionDate);
        logger.info('Version:', data.version, data.versionDate);
      }

      // Church Name setzen (aus AppConfig)
      if (data.churchName && typeof window.setChurchName === 'function') {
        window.setChurchName(data.churchName);
      }

      // Tokens speichern (auch ohne Login für CSRF-Schutz)
      if (data.csrfToken) {
        this.csrfToken = data.csrfToken;
      }
      if (data.uploadAuthToken) {
        this.uploadAuthToken = data.uploadAuthToken;
      }
      if (data.wsToken) {
        this.wsToken = data.wsToken;
      }

      // Pending database migrations (api/migration-status.php): an admin gets the list, everyone
      // else is reported as signed out with a notice for the sign-in screen.
      this.#setMigrationStatus(data);
      this.updatingMessage = data.updating ? (data.message || 'The app is being updated.') : '';

      if (data.loggedIn && data.user) {
        this.user = data.user;

        // ShareLinks an dataService übergeben
        if (data.shareLinks) {
          dataService.setShareLinks(data.shareLinks);
        }

        logger.success('Session active', { user: this.user.email });
        logger.groupEnd();
        return true;
      }

      logger.info('No active session');
      logger.groupEnd();
      return false;

    } catch (error) {
      logger.error('Session check failed', error);
      logger.groupEnd();
      return false;
    }
  }

  #setMigrationStatus(data) {
    this.pendingMigrations = Array.isArray(data.pendingMigrations) ? data.pendingMigrations : [];
    this.migrationsUntracked = !!data.migrationsUntracked;
  }

  /**
   * Asks session.php again whether migrations are still pending (the admin's "Check again", and
   * the sign-in screen waiting for an update to finish). Only reports the answer: it may belong
   * to an older session than the one signed in by now, so nothing is stored here. Throws when
   * the server can't be asked.
   * @returns {Promise<{loggedIn: boolean, updating: boolean, pending: string[], untracked: boolean}>}
   */
  async fetchMigrationStatus() {
    const response = await fetch('/api/session.php', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`session.php: HTTP ${response.status}`);
    const data = await response.json();
    return {
      loggedIn: !!data.loggedIn,
      updating: !!data.updating,
      pending: Array.isArray(data.pendingMigrations) ? data.pendingMigrations : [],
      untracked: !!data.migrationsUntracked,
    };
  }

  // ============================================================
  // LOGIN
  // ============================================================

  /**
   * Login durchführen
   * @param {string} username 
   * @param {string} password 
   * @returns {Promise<{success: boolean, user?: object, error?: string}>}
   */
  async login(username, password) {
    logger.group('🔐 Login');

    if (!username?.trim() || !password) {
      logger.groupEnd();
      return { success: false, error: 'Please enter your email and password' };
    }

    try {
      this.#emitProgress(10, 'Authenticating...');

      // Server hasht mit Argon2id (Klartext via HTTPS).
      // Für Auto-Migration alter Accounts wird zusätzlich der SHA256-Hash
      // mitgeschickt — der Server matcht damit Legacy-Passwörter und
      // re-hasht sie sofort mit Argon2id.
      const sha256Legacy = await this.#hashPassword(password);

      this.#emitProgress(30, 'Verifying credentials...');

      // Send to PHP backend
      const response = await fetch('/api/login.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim().toLowerCase(),
          password: password,           // Klartext für Argon2id-Verify
          legacyHash: sha256Legacy,     // SHA256 für Migration alter Accounts
        })
      });

      const result = await response.json();

      if (result.success && result.user) {
        this.user = result.user;
        this.#setMigrationStatus(result);

        // Tokens speichern
        if (result.csrfToken) {
          this.csrfToken = result.csrfToken;
        }
        if (result.uploadAuthToken) {
          this.uploadAuthToken = result.uploadAuthToken;
        }
        if (result.wsToken) {
          this.wsToken = result.wsToken;
        }

        // ShareLinks an dataService übergeben
        if (result.shareLinks) {
          dataService.setShareLinks(result.shareLinks);
          logger.info(`Auth: ${Object.keys(result.shareLinks).length} share links received`);
        }

        this.#emitProgress(100, 'Login successful!');

        logger.success('Login successful', { user: this.user.email });
        
        eventBus.emit(EVENTS.AUTH_LOGIN, { user: this.user });

        logger.groupEnd();
        return { 
          success: true, 
          user: this.user
        };

      } else {
        logger.warn('Login rejected:', result.error);
        logger.groupEnd();
        return { success: false, error: result.error || 'Invalid email or password' };
      }

    } catch (error) {
      logger.error('Login failed', error);
      logger.groupEnd();
      return { success: false, error: 'Connection error - please try again' };
    }
  }

  // ============================================================
  // LOGOUT
  // ============================================================

  /**
   * Logout durchführen
   */
  async logout() {
    logger.info('Logout');

    try {
      await fetch('/api/logout.php', { method: 'POST' });
    } catch (e) {
      // Ignorieren, Session wird trotzdem lokal gelöscht
    }

    this.user = null;

    // CACHE LEEREN: Damit beim nächsten Login keine alten Daten da sind
    dataService.clear();

    eventBus.emit(EVENTS.AUTH_LOGOUT);

    // Seite neu laden
    window.location.reload();
  }

  // ============================================================
  // GETTERS
  // ============================================================

  /**
   * Prüfe ob eingeloggt
   * @returns {boolean}
   */
  isLoggedIn() {
    return this.user !== null;
  }

  /**
   * Hole User-Daten
   * @returns {object|null}
   */
  getUser() {
    return this.user;
  }

  /**
   * Hole User-Permissions
   * @returns {object}
   */
  getPermissions() {
    if (!this.user || !this.user.permissions) {
      return {};
    }
    return this.user.permissions;
  }

  /**
   * Prüfe ob User Admin ist
   * @returns {boolean}
   */
  isAdmin() {
    return this.user?.permissions?.Admin === true;
  }
  /** Ausnahmen des Admins (Benutzer.Restrictions) — z. B. der Assistent. Nur Anzeige; der Server prüft selbst. */
  getRestrictions() {
    const r = this.user?.restrictions || {};
    return { noDeleteCategories: (r.noDeleteCategories || []).map(Number), noApproveCheckRequests: !!r.noApproveCheckRequests, noManageUsers: !!r.noManageUsers,
      noDeleteServices: !!r.noDeleteServices, noEmail: !!r.noEmail, noAi: !!r.noAi };
  }

  /** Darf Termine (Dienste) löschen? (Ausnahme noDeleteServices — der Server sperrt selbst) */
  canDeleteServices() {
    return !this.getRestrictions().noDeleteServices;
  }

  /** Darf Mails schreiben? (Ausnahme noEmail, z. B. Bulletin-Rolle — der Server sperrt mail-send.php selbst) */
  canSendEmail() {
    return !this.getRestrictions().noEmail;
  }

  /** Darf KI-Funktionen nutzen? (Ausnahme noAi — der Server sperrt api/ai-*.php selbst) */
  canUseAi() {
    return !this.getRestrictions().noAi;
  }

  /** Darf Rechte vergeben (Admin ohne die Ausnahme „keine Rechte vergeben")? */
  canManageRights() {
    return this.isAdmin() && !this.getRestrictions().noManageUsers;
  }

  /** Darf Werke dieser Archiv-Kategorie löschen? (Admin-Recht separat prüfen) */
  canDeleteInCategory(categoryId) {
    return !this.getRestrictions().noDeleteCategories.includes(Number(categoryId));
  }

  /**
   * Darf dieses Werk (und seine Dateien) löschen? Prüft die Kategorie des Werks und seines Bands
   * (Works-Cache). Nur zum Ausblenden der Mülleimer — der Server prüft selbst (user-restrictions.php).
   */
  canDeleteWork(work, works = []) {
    const blocked = this.getRestrictions().noDeleteCategories;
    if (!blocked.length || !work) return true;
    const f = work.fields || work;
    if (blocked.includes(Number(f.CategoryID))) return false;
    if (!f.ParentWorkID) return true;
    const parent = (works || []).find(w => String(w.id ?? w.fields?.WorksID ?? w.WorksID) === String(f.ParentWorkID));
    return !parent || !blocked.includes(Number((parent.fields || parent).CategoryID));
  }


  /**
   * Admin-Vorschau „User View" (Services → „Simulate user view"): solange aktiv, zeigt die
   * Oberfläche das Archiv so, wie ein normaler Nutzer es sieht — schreibgeschützt, auch in
   * Werk-Modalen, die aus dem Dienst-Modal aufgehen. Reine Anzeige: der Server prüft weiter
   * die echten Rechte. Den echten Admin-Status liefert getPermissions() unverändert.
   * @param {boolean} on
   */
  setUserViewSimulation(on) {
    this._simulateUserView = !!on;
  }

  /** @returns {boolean} läuft gerade die Admin-Vorschau „User View"? */
  isSimulatingUserView() {
    return !!this._simulateUserView;
  }

  /**
   * Darf der User Archiv-Inhalte ändern (Werke, Dateien, Komponisten, Links)?
   * Die `Archive`-Permission gibt nur den Tab frei = NUR LESEN.
   * Spiegelt aclCanEditArchive() in api/table-acl.php.
   * In der Admin-Vorschau „User View" immer false (siehe setUserViewSimulation).
   * @returns {boolean}
   */
  canEditArchive() {
    if (this._simulateUserView) return false;
    const p = this.user?.permissions || {};
    return p.Admin === true || p.MusicEditor === true || p.Complete === true;
  }

  /**
   * Hole CSRF Token für API-Requests
   * @returns {string|null}
   */
  getCsrfToken() {
    return this.csrfToken;
  }

  /**
   * Hole Upload Auth Token für Node.js Server
   * @returns {string|null}
   */
  getUploadAuthToken() {
    return this.uploadAuthToken;
  }

  // ============================================================
  // PROGRESS CALLBACKS
  // ============================================================

  /**
   * Registriere Progress-Callback
   * @param {function} callback 
   */
  onProgress(callback) {
    if (typeof callback === 'function') {
      this.progressCallbacks.push(callback);
    }
  }

  #emitProgress(percent, message) {
    this.progressCallbacks.forEach(cb => cb({ percent, message }));
  }

  // ============================================================
  // PRIVATE HELPERS
  // ============================================================

  /**
   * Hash password with SHA-256
   * @param {string} password 
   * @returns {Promise<string>}
   */
  async #hashPassword(password) {
    const encoder = new TextEncoder();
    const data = encoder.encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }
}

export const authService = new AuthService();
export default authService;