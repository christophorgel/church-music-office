---
title: Open and edit a piece of music
summary: What every archive dialog has in common; its header, fields, links and recordings, the Scores dialog with uploads and PDF tools, deleting, and what happens when two people save at once.
audience: [staff, musician]
order: 15
contexts: [dialog:archive]
related: [Archive, Settings/archivetypes, Settings/modalbuilder, Services, dialog:archive-hymn, dialog:archive-psalm, dialog:archive-alleluia, dialog:archive-choir, dialog:archive-dismissal, dialog:archive-ensemble, dialog:archive-instruments, dialog:archive-liturgy, dialog:archive-orchestra, dialog:archive-organ, dialog:archive-organ-plus, dialog:text]
---

Click a piece in the Archive and it opens in a dialog: its title and composer at the top, its fields on the left, links and recordings on the right, and its score as a page preview beside them. The pencil ({{ui:Edit}}) turns the fields on, {{ui:Save}} writes them, and {{ui:Scores}} at the bottom opens the files of the piece. Which fields you see depends on the category: each one has its own form, described on its own page.

<!-- more -->

## Who may do what

You need the Archive right to open the Archive and look at a piece. To change anything you need the Admin right or one of the two archive rights an administrator can tick in your account, {{ui:Archive editing}} or {{ui:Music Editor}}. Without them the dialog has no pencil and no trash can, the fields stay gray, and in the Scores dialog you can look at and download files but not add, retype or delete them. The server checks the same rights: a write it refuses answers "Archive is read-only for you".

Deleting a piece needs the Admin right. An administrator whose account has the limit "May not delete pieces in …" sees no trash can for pieces of those categories; if such a delete reaches the server anyway, it answers "You may not delete pieces of this archive category (e.g. organ pieces)." (for a file: "You may not delete files of this archive category (e.g. organ pieces).").

## Which form opens

Every piece belongs to a category, and the category decides which form the dialog shows. {{church}} sets this in Settings under {{ui:Archive Types}}, column {{ui:Form}}; see [Archive types](/help/settings/archive-types). A category without a form of its own falls back to a built-in choice (Choir, Organ, Orchestra, Hymn, Psalm, Liturgy, Instruments, Alleluia, Organ +), and anything else opens the Hymn form. The forms themselves are edited in the [Modal Builder](/help/settings/modal-builder).

The categories of {{church}} and the file types each one accepts under {{ui:Scores}}:

{{list:upload-types}}

The pages for the single forms: [Hymn](/help/archive/hymn), [Psalm](/help/archive/psalm), [Alleluia](/help/archive/alleluia), [Choir](/help/archive/choir-anthem), [Dismissal](/help/archive/dismissal), [Ensemble](/help/archive/ensemble), [Instruments](/help/archive/instruments), [Liturgy](/help/archive/liturgy), [Orchestra](/help/archive/orchestra), [Organ](/help/archive/organ), [Organ +](/help/archive/organ-plus), [Text](/help/archive/text).

## The header

From left to right:

- The category badge. While you edit, it becomes a list ({{ui:Switch category (layout)}}). Choosing a category with a different form asks "Switch layout to "…"? Current entries will be saved." and {{ui:Switch}} saves what you typed, closes the dialog and opens the piece again in the new form. A category with the same form only changes the field rules; the new category is written with {{ui:Save}}.
- The title. If the piece has an opus number that is not part of the title, it is shown in front of it.
- 🏷️ {{ui:Print}} (Hymn, Psalm, Choir and Ensemble forms) opens "Print label for "…"" to print a label for the folder.
- 🪄 {{ui:Re-analyze with AI}} appears when the piece has a score PDF and is not marked complete; it reads the PDF again with AI.
- 📚 appears while you edit, when the piece has a score PDF and is not itself part of a collection. For a single piece it reads {{ui:Analyze / split into pieces}}, for a collection {{ui:Edit pieces (pages, fields, AI table of contents)}}; both open the pieces editor. See [Import music](/help/archive/import).
- ✏️ {{ui:Edit}} switches to editing. ✏️ is only there if you may change the Archive.
- 🗑️ {{ui:Delete}} deletes the piece (see below). It is only there if you may delete pieces of this category.
- ? ({{ui:Help}}) opens the manual's text for this form right under the header. {{ui:Read the full article}} opens the manual.
- × closes the dialog.

Under the header the dialog tells you when someone else has the same piece open, for example "Anna also has this open". Nothing is locked; it is a hint to coordinate.

The address bar shows `?work=<number>` while a piece is open. You can send that link to a colleague; it opens the same piece.

## Look and edit

In view mode the fields are read-only, and a yes/no field that is not set (Preferred, Rating, OLQA Archive, Format) is hidden so that the dialog stays short.

1. Choose the pencil ({{ui:Edit}}). The fields turn editable, the hidden yes/no fields appear as check boxes.
2. Change what you need.
3. Choose {{ui:Save}}. The app writes only the fields you changed and shows "Saved". The dialog returns to view mode.

{{ui:Cancel}} leaves edit mode without saving. Your typing stays in the form until you close the dialog, so you can go back to editing; close and reopen the piece to see what is saved. A few things save at once, without {{ui:Save}}: external links, Sundays, YouTube suggestions, the verses of a psalm, and everything you do in the Scores dialog.

Required fields of the category are marked, and a required field that is still empty is highlighted. Which fields are required depends on the category: a choir piece needs language, voicing, key and difficulty, an organ piece only title and composer. Fields the category does not need are hidden (an organ piece shows no Language), and a field the category requires but the form does not contain is added below the form's fields.

### The kinds of fields

| Field | What goes in |
| --- | --- |
| {{ui:Title}} | The title. If you type an opus number into it, the app moves it to {{ui:Opus / Catalog No.}} when you leave the field and says "Opus moved out of the title: …". |
| {{ui:Opus / Catalog No.}} | Opus or catalog number, written as "Op. 65 No. 2" or "BWV 552". The app brings what you type into that form. |
| {{ui:Composer}} | A list of all composers, sorted by last name. New composers are added under [Composers](/help/archive/composers). |
| {{ui:Language}} | A list of the languages set up for {{church}}. |
| {{ui:Key}} | A list of keys, major and minor. |
| {{ui:Difficulty}} | {{ui:Easy}}, {{ui:Medium}} or {{ui:Hard}}. |
| {{ui:Duration}} | Minutes and seconds, "4:30". A plain number becomes minutes ("4" turns into "4:00"). |
| {{ui:Voicing}} or {{ui:Instrumentation}} | Free text, for example "SATB" or the instruments. |
| {{ui:Rehearsals needed}} | How many choir rehearsals the piece needs (0 to 20). When the piece is put into a service, the app fills it into the rehearsals before it. |
| {{ui:Format}} | {{ui:Digital only (no physical copy)}} when there is no paper copy. |
| {{ui:Mass Part}} | Only for a movement inside a Mass setting: Kyrie, Gloria and so on. |
| {{ui:Lectionary Cycle}} | A, B or C for a psalm or an Alleluia verse. |
| {{ui:Hymnal}} and {{ui:Number}} | The hymnal and the number in it, on the Hymn form. |
| {{ui:Tune Name}} or {{ui:Hymn Tune — search by hymn or tune name}} | The hymn tune the piece is based on. |

### Status and license

Under the links on the right (or under the fields, depending on the form) is the block {{ui:Status & License}}:

- {{ui:Preferred}}: {{ui:Mark as Preferred}} puts a star on the piece. In the Archive list it is the ★.
- {{ui:One & Done Choir}} (Choir and Ensemble forms): {{ui:Suitable for One & Done choir}} marks a piece a choir can sing after one rehearsal.
- {{ui:Rating}}: {{ui:Bad — do not use again}}. Preferred and Bad exclude each other: ticking one clears the other.
- {{ui:Entry is complete}} (edit mode only): the manual check mark that the entry is done. Once it is set, the 🪄 button disappears.
- {{ui:OLQA Archive}}: the piece belongs to the parish's own holdings.
- {{ui:License & copyright}}: which license covers the piece ({{ui:OneLicense}}, {{ui:CCLI}}, {{ui:Public domain}}, {{ui:Other (own permission)}}, {{ui:No license needed}}), the rights holder and the copyright line. 📄 {{ui:Read © from PDF}} reads the © notice from the score with AI and fills the line; it answers "© notice read from the score — please check the line." or "No © notice found on the score." The line is shown as {{ui:Copyright}} in view mode. It feeds the weekly license report.

## Links and recordings

{{ui:External Links}} lists the web links of the piece. A YouTube link (▶) plays in a player at the top of the column when you click it; any other link (↗) opens in a new tab. {{ui:Add Link}} asks "Enter URL:" and saves the link at once. While you edit, every link has a ✕ ({{ui:Delete link}}); the app asks "Delete this link?".

If the piece has neither a recording nor a link, the column offers {{ui:Recording suggestions}}: {{ui:Search YouTube}} shows the first three YouTube hits for title and composer, each with a play button. {{ui:Use as link}} saves a hit as an external link ("Link added"). While you edit, the search runs by itself.

Audio and video files of the type Recording are listed under {{ui:Recordings}} with a player and a download arrow. Files of the type Rehearsal Track appear as buttons under {{ui:Rehearsal tracks}} (Soprano, Alto, Tenor, Bass …), with one player for all of them. MIDI and MusicXML files are listed among the links as {{ui:Practice Tracks}} and open the practice player.

## Assigned Sundays

The Hymn, Psalm, Alleluia, Choir and Ensemble forms carry the panel {{ui:Liturgical Year — Assigned Sundays}}: the Sundays and feasts the piece is meant for, as chips grouped by season (a long list is folded behind "+5 more"). {{ui:Identify Sundays}} lets the AI read the piece and propose Sundays; tick the ones you want and choose {{ui:Apply selected}} ("Saved 3 Sunday(s)"). If nothing fits, it says "No matching Sundays found." {{ui:Edit}} next to it lets you pick Sundays by hand. Both save at once. Without edit rights you see the chips but neither button.

## The score preview

When the piece has a score PDF, a third column on the right shows it one page at a time. Turn pages with ‹ ›, the arrow keys, or the mouse wheel over the page. Which file is shown depends on the form (a psalm prefers the Cantor sheet, a choir piece the octavo).

While you edit, the preview gets tools: ⟲ {{ui:Rotate left & save}}, ⟳ {{ui:Rotate right & save}} and ✂️ {{ui:Crop — with preview}}. They change the stored file. A double-click on a page marks it for deletion ("Scroll or use ‹ › to turn pages. Double-click a page to delete it."); double-click again to keep it. The marked pages are deleted when you leave edit mode, whether by {{ui:Save}}, {{ui:Cancel}} or closing: "Deleting 2 pages in the background…", then "2 pages deleted". You cannot delete every page, and a piece that is part of a collection shares its PDF with the other pieces, so its pages cannot be deleted.

## Scores: the files of a piece

{{ui:Scores}} at the bottom of the dialog shows how many files the piece has and opens the dialog "Scores (n)". Each file is one row: its type, the file name, and buttons.

- Click the name of a PDF, or 👁️ ({{ui:View / rotate / crop}}), to open it in the viewer. Other files download when you click their name. Hold Cmd or Ctrl to open a PDF in a new tab instead.
- ▶️ ({{ui:Play recording}}) plays an audio or video file in the row.
- 🎹 ({{ui:Open practice player}}) opens a MIDI or MusicXML file in the practice player.
- ✏️ ({{ui:Change type}}) lets you pick another file type; the file is renamed to match ("File type updated").
- 🗑️ deletes the file after "Delete file "…"?". It is only there if you may delete pieces of this category.

The file types of {{church}}:

{{list:file-types}}

### Upload a file

1. Open {{ui:Scores}}. At the bottom is the drop zone "Drop files here or click to select".
2. Drop one or more files on it, or click it and pick them. PDF, JPG, PNG, Dorico, MIDI, MusicXML and audio or video files are accepted; there is no size limit.
3. The dialog asks "Which type is this?" and lists the types this category accepts. Pick one. For a publisher's download the app preselects the type from the end of the file name, if the category accepts it: "…-Inst Parts.pdf" is an Instrumental Part, "…-Choral.pdf" an Octavo, "…-Full Score.pdf" a Full Score. Check it before you upload.
4. Choose {{ui:Upload}}. The file goes straight to the parish's Google Drive; a bar shows the progress, then "Upload complete!" and the list shows the new file.

Before uploading, the app checks whether the very same file is already in the archive. If it is, it says "⚠ “file.pdf” is already in the archive." and names the pieces it belongs to. Choose {{ui:Attach anyway}} or {{ui:Cancel}}.

Some forms allow only one file of a type (a psalm has one Cantor sheet and one Melody, an instrumental piece one Full Score). Once such a file exists, its type is no longer offered.

### The PDF viewer

The viewer shows the PDF with your browser's PDF controls. If you may change the Archive, its header carries tools:

| Button | What it does |
| --- | --- |
| ⟲ {{ui:Rotate all pages left & save}}, ⟳ {{ui:Rotate all pages right & save}} | Turn every page and store the file ("PDF rotated & saved"). |
| ⟳ Pages ({{ui:Rotate single pages}}) | Opens {{ui:Rotate pages}}: turn single pages with ⟲ and ⟳, or all with {{ui:All}}, then {{ui:Save}} ("Pages rotated & saved"). |
| ✂️ ({{ui:Crop / trim — with preview}}) | Opens {{ui:Crop PDF}}: drag a frame on each page, {{ui:Reset this page}} restores it, {{ui:Delete page}} marks a page, then {{ui:Apply & Save}}. |
| 🗑 ({{ui:Delete pages}}) | The same dialog, for deleting pages only. Not offered for a piece inside a collection. |
| ↗ ({{ui:Open in new tab}}) | Opens the PDF in a new browser tab, from where you can download it. |

All of these overwrite the stored file. For a piece inside a collection only its own pages are changed; the rest of the shared file stays as it is.

## Delete a piece

1. Choose 🗑️ ({{ui:Delete}}) in the header.
2. The app asks "Delete "Title"?" and warns: "The linked PDFs are deleted too. This cannot be undone." For a collection it counts the pieces: "This collection has 12 sub-entries. They will be deleted too, together with the linked PDFs. This cannot be undone."
3. Confirm. The piece, its files and its sub-entries are gone, and the dialog closes ("Entry deleted" or "13 entries deleted").

If the server refuses, the dialog stays open and says "Failed to delete: …" with the reason.

## When two people edit the same piece

Saving writes only the fields you changed, so two people editing different fields do not get in each other's way. If someone else saved one of the fields you changed while your dialog was open, nothing is written yet and a box "Changed by someone else" opens: "Anna saved this field while you had the dialog open. Nothing of yours has been saved yet. Choose which value stays." For each field you choose {{ui:Theirs}} or {{ui:Yours}}, then {{ui:Save}}. {{ui:Cancel}} saves nothing: "Not saved. Your changes are still in the form." If the other person deleted the piece in the meantime, you see "This entry has been deleted by someone else. Your change could not be saved." and the dialog closes.

## Collections

A collection (a hymnal, an organ album, a Mass setting) is a piece with pieces inside it. Its dialog shows fewer fields and a table of contents of its pieces; the pieces are opened from there and edited with 📚. The categories, fields and files of the pieces are described in [Import music](/help/archive/import).
