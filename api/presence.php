<?php
/**
 * api/presence.php — who is online, and when each user was last seen.
 *
 * Benutzer.LastSeen is the last time a user had the app open and is never cleared (Settings →
 * Users). The desktop app writes it with every heartbeat. Signing in and starting the app write
 * it too, which is all the mobile app does, since it sends no heartbeat. Leaving the app
 * (sign-out, closing the tab) sets Benutzer.IsOffline instead, which takes the user off the
 * online list at once. The next heartbeat clears the flag again.
 *
 * These writes carry RevisionPDO::NO_BUMP: presence is not a change to the users table that a
 * browser has to reload for.
 */

require_once __DIR__ . '/table-revisions.php';

/** Signed in or started the app: seen now. Leaves the offline flag to the heartbeat. */
function presenceSeen(PDO $pdo, int $userId): void {
    $pdo->prepare('UPDATE ' . RevisionPDO::NO_BUMP . ' Benutzer SET LastSeen = NOW() WHERE id = ?')->execute([$userId]);
}

/** Heartbeat of a signed-in user: seen now, and online. */
function presenceTouch(PDO $pdo, int $userId): void {
    $pdo->prepare('UPDATE ' . RevisionPDO::NO_BUMP . ' Benutzer SET LastSeen = NOW(), IsOffline = 0 WHERE id = ?')->execute([$userId]);
}

/** The user left: off the online list right away, LastSeen stays. */
function presenceMarkOffline(PDO $pdo, int $userId): void {
    $pdo->prepare('UPDATE ' . RevisionPDO::NO_BUMP . ' Benutzer SET IsOffline = 1 WHERE id = ?')->execute([$userId]);
}

/** Users with a heartbeat in the last $seconds seconds who have not left since. */
function presenceOnlineUsers(PDO $pdo, int $seconds, bool $withEmail = false): array {
    $columns = 'id, Vorname, Nachname' . ($withEmail ? ', Email' : '');
    $stmt = $pdo->query(
        "SELECT $columns FROM Benutzer
         WHERE IsOffline = 0 AND LastSeen >= NOW() - INTERVAL " . max(0, $seconds) . " SECOND
         ORDER BY Vorname"
    );
    return $stmt->fetchAll(PDO::FETCH_ASSOC);
}
