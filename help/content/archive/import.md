---
title: Import scores
summary: Add one or many PDF scores to the Archive with Add to archive, let the AI read them, catch duplicates, review each work, and re-analyze a piece later.
audience: [staff]
order: 15
related: [Archive, dialog:archive, dialog:archive-hymn, dialog:archive-choir, dialog:archive-organ, dialog:archive-liturgy, Settings/general]
---

{{ui:Add to archive}} in the Library is the one way to bring new music into the Archive. Drop one or many PDF files; each goes straight to Google Drive, the AI reads title, composer and category from its first pages, and the app looks for duplicates. You then review every work before it is created: check the fields, decide what to do about a duplicate, trim pages, split a volume into pieces. One file opens its review at once and the new piece afterwards; several files are listed and reviewed one after another. You need the Admin right or "Archive editing" to import.

<!-- more -->

## Before you start

- You need the Admin right or the right "Archive editing" or "Music Editor". Without it the button is not there and the server refuses with "Archive is read-only for you".
- Only PDF files are accepted ("Only PDF files can be imported here"), at most 50 at a time ("At most 50 files at once"). There is no size limit: files go straight to Google Drive, and files over 8 MB are shrunk on the way (same pages, same picture) when that saves at least 15 percent.
- The AI is set up by an administrator under Settings, General, in "AI (Claude)". Without it the importer still works: the dropzone says "Duplicates are checked; you fill in title, composer and category", and the title is taken from the file name.

## Start

1. In the Library, choose {{ui:Add to archive}}. The window {{ui:Add to archive}} opens with the dropzone "Drag PDF files here or click to choose".
2. Drop your PDF files on it, or click it and pick them.

What happens next depends on how many files you dropped on an empty table.

### One file

A card shows the steps as they run: {{ui:Check the archive for the same file}}, {{ui:Upload to Google Drive}}, {{ui:Prepare preview}} and {{ui:AI reads title, composer and category}} ("AI analysis… (usually 10–40 seconds)"). The footer reminds you: "AI values are only suggestions — you check every field next."

- While it runs you can {{ui:Cancel upload}} or, during the analysis, {{ui:Skip AI — fill in by hand}}.
- If the very same file is already in the Archive, the card stops before anything is uploaded: "⚠ This file is already in the archive." with the piece it belongs to. Choose {{ui:Open existing work}} to go there, {{ui:Continue anyway}} to import it nonetheless, or {{ui:Cancel}}.
- If a step fails, choose {{ui:Retry}}, {{ui:Fill in by hand}} (when the file is already uploaded) or {{ui:Choose another file}}.
- When the file is ready ("Ready — the review opens."), the review opens by itself. {{ui:Discard}} throws the upload away.

After {{ui:Create work}} in the review the window closes and the new piece opens in its dialog, in edit mode when fields are still missing.

### Several files

The files are listed in a table with the columns {{ui:File}}, {{ui:Title}}, {{ui:Composer}}, {{ui:Category}} and {{ui:Check}}. Two files are uploaded and analyzed at a time; the rest wait ("Waiting…"). You do not have to wait for all of them: "You can start reviewing now — the rest are uploaded and analyzed in the background."

The status under the file name tells you where each file stands:

| Status | Meaning |
| --- | --- |
| "Checking the archive 40%", "Uploading 70%", "Preparing…", "AI analysis…" | In progress. {{ui:Stop}} halts the file. |
| "⚠ Already in the archive: …" | The identical file is already attached to a piece. {{ui:Continue}} uploads and reviews it anyway; × removes it. |
| "Ready to review" | Analysis done. {{ui:Review}} opens it. A badge "−30% size" means the file was shrunk; "medium" or "low" is the AI's confidence. |
| "⚠ last import failed" | The import of this file did not go through; review and import it again. |
| "Importing…", "✓ Imported" | Done. {{ui:Open}} opens the new piece. "incomplete" means required fields are still empty. |
| "✓ Added to existing work", "✓ Replaced existing file", "Skipped", "Stopped" | Decided in the review. |
| "⚠ Not confirmed — check the archive" | The server did not answer. Look in the Archive before you import this file again. |
| "⚠ …" (red) | The analysis failed. {{ui:Fill in by hand}} reviews it without the AI, {{ui:Retry}} runs it again. |

The {{ui:Check}} column is the result of the duplicate check: "no duplicate", "⚠ Possible duplicate: …" (a strong match), "⚠ Similar: …" (a weaker one), "ℹ other edition" (a hymn with the same title and tune, which is not a duplicate), "⚠ Same file twice" (the same file is in this batch twice) or "⚠ Just imported: …" (a work with this title and composer was imported a moment ago in this session). Click the warning to compare both scores side by side.

{{ui:🔍 Review}} at the top opens the first file that is ready and then the next one after each decision. {{ui:Done}} at the bottom finishes (see [Finish](#finish)).

## The review

The review window is titled "Review: filename (2/7)". On the left is the score, on the right the form. In the footer: {{ui:Close}} keeps the file in the list, {{ui:Skip →}} puts it at the end of the queue until all other files are done, {{ui:🗑 Delete}} throws the file away without asking, and {{ui:Import →}} (or {{ui:Create work}} for a single file) creates the work. The arrow keys do the same: "← delete · → import". While you are in a text field, the arrow only acts when the cursor is at the end or the start of the text.

The status line at the bottom left tells you what the AI did: "AI values are suggestions (blue) — check every field." Blue fields are suggestions and turn normal once you change them. If the analysis failed, it reads "AI analysis failed: … — please fill in the fields."

### Fix the score first

Above the preview:

- ⟲ and ⟳ rotate all pages ("All pages rotated — the rotated file is imported.").
- {{ui:✂️ Crop}} opens a window to trim the margins and drop pages, with a preview.
- {{ui:🗑 Pages}} opens {{ui:🗑 Delete pages}}: "Click the pages to leave out. The file is shortened before the import — the upload on Google Drive stays untouched until then." You can also double-click a page in the preview to mark it; the status says "2 pages (1, 2) will be deleted on import."
- {{ui:🔍 Re-analyze}} reads title and composer again from the page at the top of the preview, for example when the title page is not page 1 ("Re-analyzed — please check the blue fields." or "No additional details found — try another page.").

All of this changes only the uploaded copy. The edited file is what gets imported.

### Duplicates

A box above the form lists what the Archive already has, with the reason for each hit: "identical file", "same title & composer", "same opus no. & composer", "similar title" or "another edition of this hymn". The box is red for a probable duplicate ("⚠ This work is probably already in the archive."), yellow for similar works, blue for other editions of a hymn ("ℹ Other editions of this hymn exist (same title and tune)."). It is checked again as you type the title and composer.

For each hit you can:

| Button | What it does |
| --- | --- |
| {{ui:Compare}} | Shows the new score and the existing one side by side in {{ui:Compare with the archive}}, with the same three choices below. Only when the existing piece has a file; otherwise it says "no score yet". |
| {{ui:Add file to this work}} / {{ui:Add this file to it}} | Attaches the new PDF to the existing piece instead of creating a new one, with the file type chosen in the form. For a piece inside a collection the file goes to the collection. |
| {{ui:Replace file}} | Replaces the existing piece's file with the new one. The old file goes to the Google Drive trash. Not offered for pieces inside a collection or for collections. |
| {{ui:Delete}} | Deletes the existing piece from the Archive (with its files), after "Delete work" is confirmed. The new file stays in the review. |

Below the list: {{ui:Create a new work anyway}} records your decision ("✓ You chose to create a new work anyway."), {{ui:Skip this file}} drops the file ("Skip “name.pdf”?" — "Nothing is created. The uploaded copy is deleted.").

If you import while a strong match stands and you have not chosen "anyway", the app asks once more: "Possible duplicate" with {{ui:Create anyway}} or {{ui:Go back}}.

### Single work, collection or sections

Above the form you choose what the file is:

- {{ui:Single work}}: one piece, one file.
- {{ui:📚 Collection}} (files with more than one page): one entry for the whole volume plus one entry per piece with its page range. "Pieces take the category of the collection; empty language and voicing come from the collection." Choose {{ui:Add pieces}} (later {{ui:Edit pieces}}) to open the pieces editor, where {{ui:🪄 Detect pieces with AI}} reads the table of contents, or you add rows by hand; {{ui:Apply}} brings the list back to the review. The AI preselects this mode for long files that look like a volume. Importing a collection without pieces asks "Create the collection without pieces?" ({{ui:Create without pieces}} or {{ui:Add pieces}}).
- {{ui:✂ Sections}} (with AI, not for organ categories): one work whose file is split into several files, such as score, parts and assembly edition. {{ui:Detect sections}} finds the parts; give each a label and a file type, or leave one out with ×.

### The form

The fields follow the category: a hymn asks for tune, hymnal and hymnal number, a choral piece for voicing and difficulty, and so on. Required fields are marked with *. The labels are {{ui:Title}}, {{ui:Category}}, {{ui:Composer}}, {{ui:Opus}}, {{ui:Publisher}}, {{ui:Language}}, {{ui:Voicing}}, {{ui:Key}}, {{ui:Difficulty}}, {{ui:Duration (m:ss)}}, {{ui:Rehearsals needed}}, {{ui:Instruments}}, {{ui:Tune (hymn melody)}}, {{ui:Alleluia Refrain}}, {{ui:Hymnal}} and {{ui:Hymnal no.}}, plus {{ui:File type}} for the imported file (preset from the category: a choral piece becomes an octavo, a hymn tune a melody, everything else a full score).

- Composer: if the AI read a name the Archive does not know, the list offers "➕ Create on import: Name"; the composer is created with the work. {{ui:➕ New composer…}} asks for last and first name. A second composer is added with {{ui:＋ co-composer…}}; never write two people into one name ("That looks like two people. Enter one composer here, then add the other with “＋ co-composer”."). See [Keep composers, hymnals and tunes tidy](/help/archive/composers).
- Tune: the same with {{ui:➕ New tune…}}. For a hymn tune, typing a title also offers "Existing hymns — pick one to take over title, tune and composer".
- Below the fields: {{ui:⭐ Favorite}}, {{ui:👎 Bad}}, {{ui:Digital only}} and {{ui:In archive}}, and the copyright line for the bulletin.
- For choral pieces, hymn tunes and the Liturgy categories, {{ui:Liturgical Year — Sundays}} suggests the Sundays the piece fits ({{ui:✨ Suggest Sundays}}, {{ui:✏️ Edit Sundays}}). "Checked Sundays are assigned after the import".
- Recordings found on YouTube appear in a column next to the score; {{ui:✓ Use as link}} adds one to the new piece.

{{ui:Import →}} needs a title ("Title required") and a category ("Pick a category"). Other empty required fields do not stop you: "Required fields missing" lets you choose {{ui:Import as incomplete}} or {{ui:Keep editing}}. An incomplete work is created and shows "incomplete" in the table.

The import itself runs in the background; the review moves on to the next file.

## Finish

{{ui:Done}} closes the table. If files are still being uploaded or analyzed, the app asks "Files still in progress" ({{ui:Finish now}} drops them, {{ui:Wait}} goes back). Imports that are still running are waited for ("Finishing imports… (1/3)", "Imports keep running on the server."); {{ui:Close now}} lets them finish on their own. A short message sums up the session, for example "3 works imported (+ 24 pieces) · 1 file added to existing works · 1 with empty required fields".

Closing the window with × while files are not imported asks "Close the import?" — "Uploaded copies of files that are not imported are discarded." {{ui:Keep working}} returns to the list.

After the import, the app keeps working for a moment: it assigns the checked Sundays, saves the recording links, matches each piece of a collection to its Sundays, and for a GIA choral piece looks for the publisher's demo recording.

## Re-analyze a piece later

A piece that already has a PDF can be read again from its dialog: the header shows 🪄 ({{ui:Re-analyze with AI}}) as long as the piece is not marked as completed. The window {{ui:Re-analyze}} reads the first page of the score ("Claude is analyzing “file.pdf” …") and shows:

- "⚠️ Possible duplicate" when another piece has the same or a similar title and composer.
- {{ui:Detected Fields}}: Title, Composer, Difficulty, Language and Voicing, each with "(current: …)" and an editable value. Fields that differ from the current value are ticked.
- For choral pieces, hymn tunes and psalms, {{ui:Liturgical Year — matching Sundays / occasions}}: Sundays the lyrics fit, with a confidence badge, and the lyrics the AI used. Add one yourself with {{ui:+ Add occasion …}}, a year ({{ui:All years}}, {{ui:Year A}}, {{ui:Year B}}, {{ui:Year C}}) and {{ui:Add}}. Other categories get {{ui:Liturgical Use}} tags instead.

{{ui:Apply selection}} writes the ticked fields into the dialog's form and switches it to edit mode: "2 field(s) — please review and Save." The Sundays are saved at once. {{ui:Cancel}} changes nothing.

This re-analysis needs the AI. An account with the Admin limit "May not use AI" gets "AI features are not enabled for your account".

## When something goes wrong

| What you see | What to do |
| --- | --- |
| "Temp file not found — please upload the file again." | The uploaded copy on the server has expired. Remove the file and drop it again. |
| "The edited copy of the file has expired — please upload the file again." | Same, after you rotated or trimmed the file. Drop it again and redo the edits. |
| "Could not store the file on Google Drive: …" | Google Drive refused the file. Nothing was created; try again later or ask an administrator to check the Drive connection. |
| "Google Drive is not connected." | The app has lost its connection to Google Drive. Ask an administrator. |
| "This is a piece in a collection — its file belongs to the whole collection and cannot be replaced here" | Open the collection and replace the file there. |
| "Import of “Title” failed: …" | The file is back to "Ready to review". Open it and try again. |
