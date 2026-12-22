---
title: Turn a PDF of a hymn into a Dorico file
summary: Upload the PDF of a hymn, psalm or SATB setting and download it as MusicXML or as a ready Dorico project in the parish layout.
audience: [director]
order: 70
contexts: [ScoreImport]
---

{{ui:Score Import}} reads the music and all verses from a PDF and gives you two files: a MusicXML file for any notation program, and a Dorico project that opens ready to print. A melody with verses goes into the parish hymn template; a four-part setting on two staves goes into a choir template with soprano and alto on the upper staff and tenor and bass on the lower one. The area appears only for the music director (an administrator without limits).

<!-- more -->

## Upload a PDF

1. Choose {{ui:⬆ Upload PDF}}, or drop the PDF on the box at the top. PDFs up to 8 MB work.
2. Wait about half a minute. The entry shows what is happening and a message appears when it is ready.

The notes are read by a music recognition program; the verses, the title and the credits are checked against the page by the AI. The notes are never changed by the AI.

## Check the result

Choose an entry to open it. On the left you see the original pages, on the right the music as it goes into Dorico, with the key, time signature, number of bars and verses above. Compare the two before you download.

If something needs your attention, a yellow box under the fields says what to check, for example a verse whose syllables did not line up well.

You can change the {{ui:Title}}, the {{ui:Lyricist (text)}}, the {{ui:Composer (music)}}, the {{ui:Subtitle}} and the {{ui:Copyright}}; for melodies also the page heading, the large text at the top of the hymn template (for example "Psalm 95"). Choose {{ui:Save titles}} and both files are made again. {{ui:↻ Run again}} reads the PDF once more from the start.

## Download

{{ui:⬇ MusicXML}} downloads the MusicXML file, {{ui:⬇ Dorico}} the Dorico project. Both buttons are also on each entry in the list.

Repeat signs, double bar lines and 1st and 2nd endings are carried over as printed: the repeat is not written out, and the text under the 1st and the 2nd ending stays in its own lyric line. The entry lists them next to the bars and verses, for example "1 repeat, 1st + 2nd endings".

The Dorico file is laid out for printing: every system runs the full width of the page, including the last one. A piece is kept on one page when it fits; the staff size is reduced a little for that, but never so much that it gets hard to read. Longer pieces go onto more pages.

## The templates

The box at the top right shows the two Dorico templates in use: the parish hymn template for melodies and the choir template for SATB settings. Choose {{ui:Replace…}} next to one to upload a new Dorico project in its place. New imports use it; older entries change only when you save their titles or run them again.
