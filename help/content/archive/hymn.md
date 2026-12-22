---
title: Keep a hymn and its hymnal numbers
summary: The Hymn form of the Archive, its tune and language fields, the table of hymnals and numbers, the organ works on the same tune, and the files of each hymnal edition.
audience: [staff]
order: 21
contexts: [dialog:archive-hymn]
related: [Archive, dialog:archive, dialog:archive-organ, Settings/hymnals, Settings/archivetypes, Services, dialog:mass]
---

A hymn in the Archive is a congregational song: its title, composer, tune and language, the hymnals it is printed in with their numbers, and its melody or octavo as a file. The same hymn in several hymnals is kept as one entry per hymnal; the Hymn form lists them together in one table, so you see at a glance where the hymn is found and under which number. Everything the form shares with the other archive dialogs is described in [Open and edit a piece of music](/help/archive/piece).

<!-- more -->

## What is on the form

{{list:dialog-fields:archive-hymn}}

{{ui:Title}} and {{ui:Composer}} stand in the first row, {{ui:Opus / Catalog No.}} below them. {{ui:Tune Name}} is a list of all hymn tunes of {{church}}; while you edit, {{ui:+ New}} next to it asks "New tune name:" and adds a tune on the spot ("Tune "X" created"). {{ui:Language}}, {{ui:Key}} and {{ui:Difficulty}} follow. Only title and composer are required for a hymn; tune, language and key may stay empty. If the hymn's category is the hymn tune category, its field rules hide {{ui:Difficulty}}.

The right column holds {{ui:External Links}}, {{ui:Recordings}}, the panel {{ui:Liturgical Year — Assigned Sundays}} and the block {{ui:Status & License}}. The header has 🏷️ {{ui:Print}} for a folder label.

## Hymnals and numbers

Under the fields is a table with the columns {{ui:Hymnal}}, {{ui:#}}, {{ui:Tune}}, {{ui:Key}} and {{ui:Scores}}. It lists every entry of the Archive that has the same tune and the same title as this one, which is how the app keeps one hymn in several hymnals: one entry per hymnal. Your own entry is highlighted; the others carry ↗ ({{ui:Open this entry}}), which opens that entry on top of this one.

To change a hymnal or a number you do not need the pencil:

1. Choose ✏️ ({{ui:Edit}}) in the row. The row turns into four fields: the hymnal, the number, the tune and the key.
2. Pick the hymnal. {{ui:New hymnal…}} at the top of the list asks "New hymnal name:" and creates the hymnal right away ("Hymnal “X” added"). Hymnals are otherwise managed under [Hymnals](/help/settings/hymnals).
3. Choose {{ui:✓ Save}} ("Saved"), or ✗ to leave the row as it was.

## Scores of each edition

The 📄 button in the {{ui:Scores}} column shows how many files that edition has and opens them ({{ui:Scores: view, add, delete}}). The dialog is the same as the one described under [Scores](/help/archive/piece#scores-the-files-of-a-piece): file name, type, viewer, and a drop zone for new files. When the table has more than one entry, the {{ui:Scores}} button at the bottom of the dialog disappears: every edition keeps its own files, so you upload per row.

In this dialog a PDF has two eye-and-pencil buttons: 👁️ ({{ui:View PDF}}) opens the viewer with the rotate and crop tools, ✏️ ({{ui:Annotate PDF}}) opens the annotator. The annotator draws on the PDF: {{ui:Pointer / Select (1)}}, {{ui:Highlight (2)}}, {{ui:Pen (3)}}, {{ui:Text (4)}}, {{ui:Eraser (5)}}, {{ui:Slur / Tie (6)}} and {{ui:Breath Mark (7)}}, with {{ui:Undo}}. {{ui:Save}} keeps the annotations with the file ("Annotations saved"), {{ui:Export}} downloads a PDF with the annotations burned in, {{ui:Download}} the original.

The Hymn form accepts the file types Melody, Octavo, Text Sheet, Other and Dorico. The score preview beside the form shows the melody, or the octavo or full score if there is no melody.

## Organ works on this tune

When the hymn has a tune, a folded section {{ui:Organ Works on this Tune}} appears under the hymnal table. Open it to see every organ piece of the Archive that is based on the same tune (chorale preludes, intonations, descants), with composer and a 📄 link ({{ui:Open sheet music}}) to its score. The organ pieces get their tune on the [Organ form](/help/archive/organ).

## Assigned Sundays

The panel {{ui:Liturgical Year — Assigned Sundays}} keeps the Sundays and feasts the hymn is meant for; see [Assigned Sundays](/help/archive/piece#assigned-sundays). A Sunday can also arrive from a service: when a planner links a hymn suggestion in a service to this entry, the Sunday of that service is added here.
