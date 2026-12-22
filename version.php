<?php
/**
 * version.php - Auto Cache-Busting
 *
 * Scannt Code-Verzeichnisse nach der neuesten Datei-Änderungszeit
 * und erzeugt einen 8-stelligen Hash. Jede Code-Änderung in
 * src/, modules/, styles/, modale/ erzeugt automatisch eine neue Version.
 */

function computeAppVersion($baseDir) {
    // mobile/ seit 05.11.2026: sonst merkt die Handy-App reine Mobile-Änderungen nicht (Versions-Check → Cache leeren)
    $dirs = ['src', 'modules', 'styles', 'modale', 'mobile'];
    $latest = 0;

    foreach ($dirs as $dir) {
        $path = $baseDir . '/' . $dir;
        if (!is_dir($path)) continue;

        $iter = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($path, RecursiveDirectoryIterator::SKIP_DOTS)
        );

        foreach ($iter as $file) {
            if ($file->isFile() && preg_match('/\.(js|css|php)$/', $file->getFilename())) {
                $latest = max($latest, $file->getMTime());
            }
        }
    }

    // Auch index.php selbst berücksichtigen
    $indexMtime = filemtime($baseDir . '/index.php');
    $latest = max($latest, $indexMtime);

    return substr(md5((string)$latest), 0, 8);
}

define('APP_VERSION', computeAppVersion(__DIR__));

/**
 * Generiere Import Map für ES-Module Cache-Busting.
 *
 * Mappt alle .js Dateien in src/, modules/, modale/ auf versionierte URLs.
 * Damit werden ALLE import-Statements (auch innerhalb von Modulen)
 * automatisch auf ?v=HASH umgeleitet → kein staler Browser-Cache mehr.
 */
function computeImportMap($baseDir, $version) {
    $imports = [];
    // mobile/ seit 05.11.2026: die Handy-App lädt ihre Module ebenfalls über die Import-Map (?v=)
    $dirs = ['src', 'modules', 'modale', 'mobile'];

    foreach ($dirs as $dir) {
        $path = $baseDir . '/' . $dir;
        if (!is_dir($path)) continue;

        $iter = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($path, RecursiveDirectoryIterator::SKIP_DOTS)
        );

        foreach ($iter as $file) {
            if ($file->isFile()
                && $file->getExtension() === 'js'
                && strpos($file->getPathname(), 'node_modules') === false
                && strpos($file->getPathname(), '/server/') === false
            ) {
                $relativePath = '/' . substr($file->getPathname(), strlen($baseDir) + 1);
                $imports[$relativePath] = $relativePath . '?v=' . $version;
            }
        }
    }

    return json_encode(['imports' => $imports], JSON_UNESCAPED_SLASHES);
}

define('APP_IMPORT_MAP', computeImportMap(__DIR__, APP_VERSION));
