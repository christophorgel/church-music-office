<?php
/**
 * Dateityp-Namen: seit 09/2026 englisch (US-Verlagsbegriffe). Die Werk-PDFs heißen
 * „<Typ> - Titel (WorksID).pdf" und wurden mit umbenannt — alte Links, Mails und
 * gespeicherte Verweise nennen aber noch die deutschen Präfixe. fileNameVariants()
 * liefert zu einem Namen beide Schreibweisen für die Files-Suche.
 */

/** Alter (deutscher) Typ-Name → neuer. Dateinamen tragen „/" als „-" (Piano-Organ). */
const FILE_TYPE_RENAMES = [
    'Partitur'      => 'Full Score',
    'Chorsatz'      => 'Octavo',
    'Klavierauszug' => 'Piano/Organ',
    'Melodie'       => 'Melody',
    'Textblatt'     => 'Text Sheet',
    'Einzelstimme'  => 'Instrumental Part',
];

/** Dateiname mit altem Präfix → neuer Name (und umgekehrt); null wenn kein Typ-Präfix. */
function fileNameTypeSwap(string $name): ?string {
    foreach (FILE_TYPE_RENAMES as $old => $new) {
        $newPrefix = str_replace('/', '-', $new);
        if (str_starts_with($name, "$old - ")) return $newPrefix . substr($name, strlen($old));
        if (str_starts_with($name, "$newPrefix - ")) return $old . substr($name, strlen($newPrefix));
    }
    return null;
}

/** [Name, Gegenstück] — für „FileName IN (?,?)"; ohne Präfix zweimal derselbe Name. */
function fileNameVariants(string $name): array {
    return [$name, fileNameTypeSwap($name) ?? $name];
}

/** Parameter für „(FileName IN (?,?) OR FilePath IN (?,?))". */
function fileNameVariantParams(string $name): array {
    $v = fileNameVariants($name);
    return [$v[0], $v[1], $v[0], $v[1]];
}
