<?php
/**
 * api/PdfMerger.php — mehrere PDFs zu EINEM zusammenführen (Ghostscript).
 *
 * Hintergrund: Der bisherige Make.com-Flow lieferte dem Kantor EINE kombinierte
 * PDF-Datei. Beim Gmail-Versand bauen wir diese selbst — Reihenfolge bleibt erhalten
 * (Titel/Programm zuerst, dann die Noten-PDFs).
 *
 * Nur Ghostscript ist auf dem Server verfügbar (kein pdfunite/qpdf). /prepress hält
 * die Qualität (kein Downsampling) — wichtig für Notensätze.
 *
 * Seit 24.10.2026 hat jede zusammengeführte Mappe US-Letter-Seiten (toLetter, scripts/pdftools/to-letter.mjs):
 * A4-Scans & Co. werden proportional eingepasst. Seit 28.11.2026 immer hochkant: Querformat-Seiten
 * werden nicht gedreht, sondern verkleinert auf ein Hochformat-Blatt gesetzt (mittig, mit Rand).
 */
class PdfMerger {

    public static function isAvailable(): bool {
        // Checked once per request. No is_executable('/usr/bin/gs'): that path lies outside
        // open_basedir and logged a PHP warning on every merge (100+ lines in the live error_log).
        static $available = null;
        if ($available === null) $available = trim((string)@shell_exec('command -v gs 2>/dev/null')) !== '';
        return $available;
    }

    /**
     * @param string[] $pdfs  Roh-Bytes der einzelnen PDFs (in gewünschter Reihenfolge)
     * @param string   $name  Dateiname der Ergebnisdatei
     * @return array{data:string,name:string,mime:string}  ein einzelner Anhang
     * @throws RuntimeException
     */
    public static function mergeToAttachment(array $pdfs, string $name = 'Cantor.pdf'): array {
        return ['data' => self::merge($pdfs), 'name' => $name, 'mime' => 'application/pdf'];
    }

    /**
     * @param string[] $pdfs  Roh-Bytes der einzelnen PDFs
     * @return string  Roh-Bytes des zusammengeführten PDFs
     * @throws RuntimeException
     */
    public static function merge(array $pdfs): string {
        $pdfs = array_values(array_filter($pdfs, fn($p) => is_string($p) && $p !== ''));
        if (count($pdfs) === 0) throw new RuntimeException('no PDFs to merge');
        if (count($pdfs) === 1) return self::toLetter($pdfs[0]);

        $tmp = [];
        try {
            $inputs = [];
            foreach ($pdfs as $bytes) {
                if (strncmp($bytes, '%PDF', 4) !== 0) throw new RuntimeException('attachment is not a PDF');
                $f = tempnam(sys_get_temp_dir(), 'pdfm_');
                if ($f === false) throw new RuntimeException('tempnam failed');
                $tmp[] = $f;
                file_put_contents($f, $bytes);
                $inputs[] = $f;
            }
            $out = tempnam(sys_get_temp_dir(), 'pdfmo_');
            $tmp[] = $out;

            $merged = self::runGs($inputs, $out, $o, $rc);
            if ($merged !== null) return self::toLetter($merged);

            // Ghostscript 10.05 stuerzt bei manchen Kombinationen ab (Segfault, rc=139), obwohl jede
            // Datei fuer sich sauber durchlaeuft — z. B. Beerdigung 09.10.2026: Gelineau-Psalm +
            // „Alleluia – Funeral" + „Holy Forever". Dann jede Datei einzeln neu schreiben und die
            // bereinigten Dateien zusammenfuegen (eine Datei, die auch einzeln scheitert, bleibt roh).
            $clean = [];
            foreach ($inputs as $f) {
                $c = $f . '.clean.pdf';
                $tmp[] = $c;
                $clean[] = self::runGs([$f], $c, $o1, $rc1) !== null ? $c : $f;
            }
            $merged = self::runGs($clean, $out, $o2, $rc2);
            if ($merged !== null) {
                error_log('[PdfMerger] direct merge failed (rc=' . $rc . '), merged after per-file rewrite');
                return self::toLetter($merged);
            }
            throw new RuntimeException('ghostscript merge failed (rc=' . $rc . '/' . $rc2 . '): ' . implode(' ', array_slice($o2 ?: $o, -3)));
        } finally {
            foreach ($tmp as $f) @unlink($f);
        }
    }

    /**
     * Alle Seiten auf US Letter hochkant — scripts/pdftools/to-letter.mjs. Schon Letter → unverändert.
     * Klappt es nicht (kein node, kaputte Datei), bleibt die PDF wie sie ist.
     */
    public static function toLetter(string $bytes): string {
        if (strncmp($bytes, '%PDF', 4) !== 0) return $bytes;
        $node = null;
        foreach ([dirname(__DIR__, 2) . '/.nodenv/shims/node', '/usr/bin/node', '/usr/local/bin/node'] as $c) {
            if (@is_executable($c)) { $node = $c; break; }
        }
        $script = __DIR__ . '/../scripts/pdftools/to-letter.mjs';
        if (!$node || !is_file($script)) return $bytes;
        $in = tempnam(sys_get_temp_dir(), 'ltr_');
        if ($in === false) return $bytes;
        $out = $in . '.out.pdf';
        try {
            file_put_contents($in, $bytes);
            $proc = proc_open(escapeshellarg($node) . ' ' . escapeshellarg($script) . ' --stdin',
                [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, dirname($script));
            if (!is_resource($proc)) return $bytes;
            fwrite($pipes[0], json_encode(['in' => $in, 'out' => $out], JSON_UNESCAPED_SLASHES));
            fclose($pipes[0]);
            $res = json_decode(trim((string)stream_get_contents($pipes[1])), true);
            $err = stream_get_contents($pipes[2]);
            fclose($pipes[1]); fclose($pipes[2]);
            proc_close($proc);
            if (empty($res['ok'])) { error_log('[PdfMerger] toLetter failed: ' . ($res['error'] ?? trim(substr((string)$err, 0, 200)))); return $bytes; }
            if (empty($res['changed'])) return $bytes;
            $letter = (string)@file_get_contents($out);
            return strncmp($letter, '%PDF', 4) === 0 ? $letter : $bytes;
        } finally {
            @unlink($in); @unlink($out);
        }
    }

    /** Ghostscript pdfwrite ueber $inputs nach $out. Liefert die Bytes oder null (rc/Ausgabe in $o/$rc). */
    private static function runGs(array $inputs, string $out, &$o, &$rc): ?string {
        // -dPassThroughJPXImages=false: JPEG-2000-Bilder (JPXDecode) beim Merge in DCTDecode
        // umkodieren. Ghostscript reicht JPX sonst unverändert durch — der GS-Renderer kann das,
        // aber viele Viewer (Apple PDFKit/Preview, mobile Apps) zeigen JPEG-2000-Seiten LEER an.
        // Gescannte Notensätze aus Drive sind teils JPX-kodiert → sonst leere Blätter im Organist-PDF.
        $o = [];
        $cmd = 'gs -dBATCH -dNOPAUSE -dQUIET -sDEVICE=pdfwrite -dPDFSETTINGS=/prepress '
             . '-dAutoRotatePages=/None -dDetectDuplicateImages=true -dPassThroughJPXImages=false '
             . '-sOutputFile=' . escapeshellarg($out) . ' '
             . implode(' ', array_map('escapeshellarg', $inputs)) . ' 2>&1';
        exec($cmd, $o, $rc);
        clearstatcache(true, $out);
        $bytes = ($rc === 0 && is_file($out)) ? (string)file_get_contents($out) : '';
        return ($bytes !== '' && strncmp($bytes, '%PDF', 4) === 0) ? $bytes : null;
    }
}
