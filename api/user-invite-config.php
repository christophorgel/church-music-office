<?php
/**
 * api/user-invite-config.php — Gültigkeit des Admin-Einladungslinks (api/user-invite.php).
 *
 * Einzige Quelle für die Zahl: index.php reicht sie als window.appSettings.inviteValidityDays
 * an die Oberfläche weiter (Hinweis + Rückfrage in modale/UserEditForm.js).
 */

const USER_INVITE_VALIDITY_DAYS = 7;
