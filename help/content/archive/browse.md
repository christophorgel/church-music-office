---
title: Find music in the Archive
summary: Search and filter the Library, read what a row tells you, open a piece, mark favorites, print labels, and know who may change the Archive.
audience: [staff, musician]
order: 10
contexts: [Archive]
related: [Services, Choir, Settings/archivetypes, Settings/hymnals, Settings/users, dialog:archive]
---

The Archive tab opens on the {{ui:Library}}: every piece of music the parish owns, grouped by composer. Type in {{ui:Search title, composer, tags, tune...}} to find a piece, narrow the list with the category and language filters, and click a row to open the piece. The star marks favorites, the warning sign marks pieces that have no score file yet. Two more tabs, {{ui:Wishlist Choir}} and {{ui:Wishlist Organ}}, keep music you would like to buy. You need the Archive right to see this area; changing anything takes the Admin right or the "Archive editing" right.

<!-- more -->

## Who sees what

- You need the Archive right to see the Archive tab. With that right alone you can search, filter, sort, open every piece and print labels, but not change anything. Favorites you can see (a filled star), but not set.
- To add, edit, upload, mark and delete, you need the Admin right or one of the rights "Archive editing" or "Music Editor". The server checks this too: without it, every change answers "Archive is read-only for you".
- Deleting a piece is for administrators only. An administrator whose account has the Admin limit {{ui:May not delete pieces in}} for certain categories does not see the delete button on pieces of those categories (nor on pieces inside a collection of such a category). The Assistant role comes with this limit for all Organ categories. The server answers "You may not delete pieces of this archive category (e.g. organ pieces)." if a delete is attempted anyway.

See [Who sees what](/help/getting-started/roles-and-access) for the roles.

## The three views

At the top of the tab:

| Tab | What it shows |
| --- | --- |
| {{ui:Library}} | All pieces with search, filters and sorting. This page. |
| {{ui:Wishlist Choir}} | Choral music you want to buy. See [Keep a wishlist](/help/archive/wishlist). |
| {{ui:Wishlist Organ}} | Organ music you want to buy. Same page. |

The address of the tab follows the view, so a link to a wishlist can be bookmarked or pasted.

## Search

Type into {{ui:Search title, composer, tags, tune...}}. The list updates while you type.

- Every word you type must occur somewhere in the piece: in its title, opus or catalogue number, tags, tune name, liturgical cycle, hymnal number, composer names or category. The words may fall into different fields: "bach toccata" finds the Toccatas by Bach.
- Capitalization, accents and punctuation do not matter.
- Matching words are highlighted in the list.
- In the composer view, a search opens the letters, composers and collections that contain a match. Clearing the search closes them again.

Keyboard: press `/` or Ctrl+K anywhere on the tab to jump into the search field. In the field, Esc clears the search and the down arrow moves into the list. In the list, the arrow keys move the highlight and Enter opens the highlighted piece or opens and closes a group.

## Filters

Next to the search field:

| Control | What it does |
| --- | --- |
| {{ui:All Categories}} | Limits the list to one main category, including all of its subcategories. Choir also lists the pieces of other categories that have an Octavo file, such as a hymn setting with orchestra: the same entry, not a copy. Hymn tunes and liturgy are left out of this. |
| The second list | Appears active once a category with subcategories is chosen. {{ui:All Subcategories}} keeps them all; a line like "Piano only" shows only the pieces filed in the main category itself. It shows "–" and is grayed out when the chosen category has no subcategories. |
| {{ui:All Languages}} | Limits the list to one language. |
| ☆ | Shows favorites only. The star is filled while the filter is on. |
| {{ui:⚠️ No scores}} | Shows only pieces that have no file at all, for example pieces created from a music plan. For a psalm the warning sign in the row also appears when only one of its two sheets is missing, but this filter only hides pieces that have at least one file. |
| {{ui:✕ Clear all}} | Appears as soon as a filter or search is set and resets all of them. |

Under the toolbar, "Showing 123 of 4567 entries" tells you how many pieces match.

The categories of {{church}} are set up under Settings, [Archive types](/help/settings/archive-types):

{{list:archive-categories}}

## Sort, view and density

To the right of the counter:

- {{ui:Composers}} groups the pieces by composer: first a row for each letter of the alphabet ("3 composers · 12 entries"), inside it one row per composer ("Bach, Johann Sebastian", "4 entries"), inside that the pieces. Pieces without a composer are listed under "Without composer" at the end, under "#". Letters and composers are closed until you click them or a search opens them.
- {{ui:List}} shows all pieces in one flat list.
- ▤ switches between compact rows and taller, more comfortable rows.
- {{ui:Sort by}} orders the pieces by {{ui:Title}}, {{ui:Composer}}, {{ui:Category}} or {{ui:Date Added}}; the arrow button next to it flips the direction.

The app remembers view, density and sorting in your browser.

## What a row shows

From left to right:

1. 📄 when the piece has at least one file, ⚠️ when it has none.
2. The title. If the piece has an opus or catalogue number, it comes first: "BWV 552, Prelude and Fugue in E-flat".
3. Under the title, the composer or composers. Psalms and Alleluias show the liturgical cycle with the composer in parentheses instead.
4. Badges for category, language and difficulty (Easy, Medium or Hard), where set.
5. The hymnal and number, for example "Gather #512", when the piece is in a hymnal.
6. The buttons of the row (see below).

A piece that is marked as bad is shown grayed.

### Collections

A collection (a hymnal, a psalter, an organ album) has one row with 📚 and a count such as "42 pieces". Collections are listed after the single pieces of a composer, in the order of their titles.

- Click the small triangle in front of the title to open or close the collection. Its pieces appear indented, in page order, each with a page badge like "p. 12–15".
- Click the title itself, or ✎ ({{ui:Open details}}), to open the collection's own entry.
- When a search matches pieces inside a collection, the collection opens with only the matches, and the count reads "3 of 42 pieces". Click that count to see all pieces, and again to go back to the matches.

### Buttons in a row

If you may change the Archive:

| Button | What it does |
| --- | --- |
| ☆ / ★ | Marks the piece as a favorite or removes the mark ("⭐ Marked as favorite", "Favorite removed"). Favorites can be filtered with the star. |
| 👎 | Marks the piece as bad ("👎 Marked as bad") or removes the mark ("Mark removed"). A bad piece is shown grayed. The mark is one flag of the piece and is the same wherever the app shows it. Pieces inside a collection have no 👎. |
| {{ui:📤 Cantor}}, {{ui:🎵 Melody}} | On a psalm that lacks its cantor sheet or its melody sheet: opens the upload dialog for exactly that file type. |
| {{ui:Upload}} | On any other piece without a file: opens the upload dialog. |
| 🗑 | Deletes the piece. The app asks "Delete "Title"?" and warns "The linked PDFs are deleted too. This cannot be undone." For a collection it tells you how many pieces go with it: "This collection has 42 sub-entries. They will be deleted too, together with the linked PDFs. This cannot be undone." Afterwards: "Entry deleted" or "42 entries deleted". Administrators only; see [Who sees what](#who-sees-what). |

Without the right to change, only a filled star for favorites is shown.

The upload dialog ({{ui:Upload Document}}) sends the file straight to Google Drive. If the same file is already attached to a piece in the Archive, it warns "⚠ “name.pdf” is already in the archive." and offers {{ui:Cancel}} or {{ui:Attach anyway}}.

## Open a piece

Click a row. The piece opens in a dialog whose layout depends on its category: a hymn, a psalm, an anthem and an organ work show different fields. [Open and edit a piece](/help/archive/piece) describes the dialog; the pages next to it describe each category. Changes made there show up in the list right away.

## Add music

{{ui:Add to archive}} at the top right opens the importer, where you drop one or many PDF files, let the AI read title, composer and category, check for duplicates and create the pieces. [Import scores](/help/archive/import) walks through it. The button is only there if you may change the Archive.

A piece can also come from a wishlist: {{ui:→ Add to Archive}} on a wishlist card creates its entry without a score.

## Print labels

{{ui:🏷️ Print Labels}} prints labels for several pieces on one sheet of 30 labels (Avery layout, letter size, 2 columns of 15). Everyone with the Archive right can use it.

1. Choose {{ui:🏷️ Print Labels}}. The dialog {{ui:Print Labels (Bulk)}} shows the 30 cells of the sheet: "Click an empty cell to select a work. Click a filled cell to clear it again."
2. Click an empty cell. In {{ui:Search by title or composer…}} type part of a title or composer, then click the piece (Enter takes the first match). The cell now shows composer and title.
3. Repeat for further cells. The counter reads "5 of 30 filled". {{ui:Clear all}} empties the sheet.
4. Choose {{ui:Print}}. The browser's print dialog opens with the labels in place; the dialog closes.

Each label prints the composer ("Bach, Johann Sebastian") in small type and the title in bold.

A single label for one piece is printed from the piece's dialog, when its header shows 🏷️: choose the position on the sheet ("Please select the position on the label sheet:") and {{ui:Print}}.

## If something does not work

| What you see | What to do |
| --- | --- |
| "Loading archive..." does not go away, or "Failed to load archive" | Reload the page. If it stays, check your connection. |
| "Archive is read-only for you" | Your account may look but not change. Ask the music director for the Admin right or "Archive editing". |
| "You may not delete pieces of this archive category (e.g. organ pieces)." | Your Admin limits exclude this category. The music director can delete it. |
| "Could not change favorite" / "Could not change mark" | The change was not saved. Try again; if it repeats, you probably lack the right to change. |
