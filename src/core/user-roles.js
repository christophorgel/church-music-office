/**
 * /src/core/user-roles.js
 *
 * Canonical role-check helpers for Benutzer records (and pre-mapped shapes).
 *
 * Rationale: the DB column is `Section Leader` (with a space). Various code
 * paths have drifted to check `user['Section Leader']`, `user.SectionLeader`,
 * `user.isSectionLeader`, sometimes comparing to `true`, sometimes `'true'`,
 * sometimes `1`. That creates silent failures when tinyint values reach the
 * frontend as different shapes. These helpers accept anything truthy-ish.
 */

function asBool(v) {
    if (v === true || v === 1) return true;
    if (v === false || v === 0 || v == null) return false;
    const s = String(v).trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes' || s === 'ja' || s === 'y' || s === 'x';
}

export function isSectionLeader(user) {
    if (!user) return false;
    return asBool(user['Section Leader'])
        || asBool(user.SectionLeader)
        || asBool(user.isSectionLeader);
}

export function isKantor(user) {
    if (!user) return false;
    return asBool(user.Kantor) || asBool(user.isKantor);
}

export function isChoirMember(user) {
    if (!user) return false;
    return asBool(user.Chor) || asBool(user.isChoir);
}

export function isOrganist(user) {
    if (!user) return false;
    return asBool(user.Organist) || asBool(user.isOrganist);
}

export function isPianist(user) {
    if (!user) return false;
    return asBool(user.Pianist) || asBool(user.isPianist);
}

export function isSubstitute(user) {
    if (!user) return false;
    return asBool(user.IsSubstitute) || asBool(user.Substitute) || asBool(user.isSubstitute);
}

export function isActive(user) {
    if (!user) return true;
    if (user.Aktiv === undefined) return true;
    return asBool(user.Aktiv);
}

export function isAdmin(user) {
    if (!user) return false;
    return asBool(user.Admin) || asBool(user.isAdmin);
}

export function getUserId(user) {
    if (!user) return null;
    return user.BenutzerID ?? user.id ?? null;
}
