---
title: Define the categories of the music archive
summary: Settings → Archive Types: the categories and subcategories of the archive, their icons, and the archive form that opens for each.
audience: [admin]
order: 80
contexts: [Settings/archivetypes]
related: [Settings, Archive, dialog:archive, Settings/modalbuilder, Settings/hymnals]
---

{{ui:Archive Types}} lists the categories of the music archive as a tree: a category named "Parent (Sub)" or "Parent +" appears under its parent, for example "Liturgy (Responsorial Psalm)" under "Liturgy". Each category has a name, an icon and the {{ui:Form}} that opens for its pieces in the Archive. The table shows how many works each holds. Categories whose names or numbers the app relies on carry a lock and cannot be deleted; renaming them asks for confirmation.

<!-- more -->

## Who sees it

Everyone who can open Settings sees the list; adding, editing and deleting need the Admin right ("Not allowed." otherwise).

## The list

Each row shows the icon, the {{ui:Name}} (subcategories indented under their parent, with their full name underneath), the {{ui:Form}} and the number of {{ui:Works}}; a parent adds "+120 in subcategories". {{ui:Search}} filters by name or form. Pills mark a "Group" (works are assigned to its subcategories only) and a "Parent missing" subcategory whose parent category does not exist. The current categories:

{{list:archive-categories}}

## Add or edit a category

1. Choose {{ui:Add Archive Type}}, or the pencil ({{ui:Edit}}) on a row.
2. Enter the {{ui:Name *}}. Use "Parent (Sub)" to place it under an existing category; the line under the form tells you where it will appear ("Appears under "Liturgy" as "Hymns"." or "Top-level category."), or warns "Parent "…" does not exist yet — it will be shown at the top level."
3. Add an {{ui:Icon}}, one emoji or symbol for lists and filters.
4. Choose the {{ui:Form}}: the archive form that opens for works in this category. See [Open and edit a piece](/help/archive/piece) for what the forms do and [Modal Builder](/help/settings/modal-builder) to change one. {{ui:— None —}} leaves the app to pick a built-in form by category.
5. Choose {{ui:Create}} or {{ui:Save}}.

A name that already exists is refused ("An archive type named "…" already exists").

### Renaming

Renaming can break things, so the app asks before it does it: when the name is used in the app's code (see below), when the category has subcategories that would no longer appear under it, or when a subcategory would leave its parent. The dialog lists the consequences; {{ui:Rename anyway}} goes ahead.

## Categories the app relies on

Several categories are looked up by name or number in the app and show a lock: Choir (anthem slots in the service forms), HymnTune (hymn slots, hymn linking and AI hymn suggestions), Liturgy and its subcategories (Responsorial Psalm, Alleluia Verse, Alleluia Refrain, Mass Settings, Gregorian Chant, Communion, Introit, Gradual, Offertory), Organ and its subcategories, Organ +, Piano and Piano +, and Other (instrument slots). Pointing at the lock says what depends on it. They can be renamed after a confirmation, but not deleted.

## Delete a category

The trash can is enabled only for a category that nothing uses. Its tooltip says why not otherwise: "Name is used in code.", "Has 3 subcategories. Delete or move them first." or "Used by 48 works". Deleting asks "Delete the archive type "…"?" and confirms "Archive type deleted".
