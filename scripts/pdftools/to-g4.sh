#!/bin/bash
# scripts/pdftools/to-g4.sh — Seiten einer Scan-PDF in 1-Bit Schwarz-Weiß umwandeln (CCITT Group 4, 300 dpi).
#
#   to-g4.sh in.pdf out.pdf [all|1,5,9] [schwelle=55%]
#
# Seite fuer Seite: Ghostscript rendert Graustufen, ImageMagick macht daraus eine einseitige G4-PDF
# in exakt der Seitengroesse, pdf-lib fuegt verlustfrei zusammen. ImageMagick am Stueck laedt alle
# Seiten in den Speicher und bricht ab ~50 Seiten ab ("cache resources exhausted").
# Ausgabe: Seitenzahl der Ergebnis-PDF auf stdout; Exit != 0 bei Fehler.
set -euo pipefail
in="$1"; out="$2"; sel="${3:-all}"; thr="${4:-55%}"
here="$(cd "$(dirname "$0")" && pwd)"
node="$(command -v node || true)"; [ -n "$node" ] || node=/var/www/vhosts/church-management.com/.nodenv/shims/node
dir="$(mktemp -d "$(dirname "$out")/g4.XXXXXX")"
trap 'rm -rf "$dir"' EXIT

if [ "$sel" = all ]; then
    n=$(gs -q -dNODISPLAY -dNOSAFER -c "($in) (r) file runpdfbegin pdfpagecount = quit")
    pages=$(seq 1 "$n")
else
    pages=$(echo "$sel" | tr ',' '\n')
fi

export in dir thr
echo "$pages" | xargs -P 4 -I{} sh -c '
    p=$(printf "%05d" {})
    gs -q -dSAFER -dBATCH -dNOPAUSE -sDEVICE=pnggray -r300 -dFirstPage={} -dLastPage={} -sOutputFile="$dir/$p.png" "$in"
    magick "$dir/$p.png" -threshold "$thr" -type bilevel -units PixelsPerInch -density 300 -compress Group4 "$dir/$p.pdf"
    rm -f "$dir/$p.png"'

"$node" "$here/merge-pages.mjs" "$out" "$dir"/*.pdf
gs -q -dNODISPLAY -dNOSAFER -c "($out) (r) file runpdfbegin pdfpagecount = quit"
