---
title: Change the layout of a service or archive form
summary: Settings → Modal Builder: the layouts of the service and archive dialogs, how to create, duplicate and delete one, and the builder with its palette, canvas and properties.
audience: [admin]
order: 130
contexts: [Settings/modalbuilder]
related: [Settings, Settings/servicetypes, Settings/archivetypes, dialog:service, dialog:archive, dialog:mass, Settings/emails]
---

{{ui:Modal Builder}} lists the layouts of the service and archive dialogs: which sections and fields a form has, which buttons sit in its header and footer, and which emails it sends. {{ui:New layout}} creates one, {{ui:Duplicate}} copies one, and the pencil opens the builder, where you drag fields from a palette onto the canvas, set their properties on the right, {{ui:Preview}} the form and {{ui:Save}}. Every save keeps the previous version on the server. A layout is used by the service types or archive categories that name it.

<!-- more -->

## Who sees it

Everyone who can open Settings sees the list; creating, editing, duplicating and deleting need the Admin right.

## The list

Each row shows the technical {{ui:Name}} (for example `mass`), the {{ui:Title}} the dialog shows, the {{ui:Mode}} ("Service" or "Archive"), {{ui:Used by}} (how many service types or archive types open it, and "Default" for a layout the app itself falls back to), the number of {{ui:Fields}} and when it was last {{ui:Modified}}. {{ui:Search}} filters by name or title. Which type opens which layout is set under [Service Types](/help/settings/service-types) and [Archive Types](/help/settings/archive-types).

## Create, duplicate, delete

- {{ui:New layout}}: choose the {{ui:Mode}} ({{ui:Service}} or {{ui:Archive}}) and a {{ui:Modal title}}; the layout name is derived from it (letters, digits, "_" and "-" only), and if that name exists you are asked for another. A service layout takes the {{ui:Service type}} it is for and starts with a "Music Selection" section and a "Notes" field; an archive layout takes its {{ui:Category}}, {{ui:Header gradient}} and {{ui:Accent color}} and starts with one empty section and the standard archive behaviors (print label, documents, links). Existing layouts are never overwritten.
- {{ui:Duplicate}} saves a copy named like the original with `_copy` and the title "(Copy)".
- {{ui:Delete}} is possible only for a layout no service type or archive type uses and that is not one of the app's defaults; the tooltip says why otherwise. It asks "Delete "…" (name)? This cannot be undone."

## The builder

The builder fills the whole window. The toolbar shows the title and name, the mode, "Unsaved changes" while there are any, {{ui:Undo}} and {{ui:Redo}} (Ctrl/Cmd+Z and Ctrl/Cmd+Y), {{ui:Preview}}, {{ui:Save}} (Ctrl/Cmd+S) and {{ui:Close}} (Escape). Closing with unsaved changes asks "This layout has unsaved changes. Close the builder and discard them?" with {{ui:Discard changes}} or {{ui:Keep editing}}.

Below are three columns:

1. **The palette** on the left. For a service layout: the {{ui:Music Fields}} grouped by Organ, Hymns, Psalm, Alleluia, Liturgy, Choir and Other, and the {{ui:General}} fields Text, Notes, Spacer, Children's Dismissal and OCIA Dismissal. For an archive layout: the {{ui:Archive Fields}} Title, Composer, Divider, Key, Difficulty, Duration, Hymnal, Hymnal Number, Tune, Language, Instrumentation, Lectionary Cycle, Verses and Alleluia Refrain. A field already on the canvas is ticked and cannot be dragged again (the divider can be used more than once).
2. **The canvas** in the middle: the sections of the form with their fields. Drag a field from the palette into a section ("Drop field here"), drag sections and fields to reorder them, choose the number of columns of a section, remove a field with ×, delete a section with its trash can, and add one with {{ui:+ Add Section}}. The header and footer rows hold the dialog's buttons.
3. **The properties** on the right, for whatever is selected: the dialog itself ({{ui:Modal Title}}, its behaviors and buttons, for an archive layout {{ui:Header Gradient}} and {{ui:Accent Color}}), a section ({{ui:Title}}, {{ui:Columns}}, column widths, {{ui:Section ID}}), a field ({{ui:Label}}, the {{ui:DB Key (Ninox field name)}} it is stored in, {{ui:Column}}, and for a music field the {{ui:Allowed Categories}}, a {{ui:Tag Filter}} and a {{ui:Default Hymn (auto-selected on new service)}}), a button (its {{ui:Behavior}} and {{ui:Position}}, {{ui:Header}} or {{ui:Footer}}; an email button also its {{ui:Template}}, which is where the assignments of [Email Templates](/help/settings/email-templates) come from), or the documents block of an archive form (its {{ui:File Categories}}, which file types may be uploaded and whether only one upload per category is allowed).

{{ui:Preview}} opens the form as a user would see it, with sample values and every control disabled; for an archive layout it opens a real piece of that category ("No records found for this category to preview." if there is none). Close it with its close button, by clicking outside, or with Escape.

## Saving

{{ui:Save}} writes the layout and says "Layout saved. Previous version kept on the server." If the layout has problems, they are saved anyway and named: "Saved with 2 warning(s): No Notes (Bemerkung) field found. Previous version kept on the server." The checks are: an empty modal title, a missing ID prefix, no sections, no fields, a field without a DB key, a service layout without a Notes field, and duplicate field IDs.

A saved layout is used the next time a dialog of that type opens. The manual's page for a layout prints its current sections and fields live, so the pages under [Services](/help/services) and [Archive](/help/archive) follow your changes.
