---
title: Keep the liturgical calendar and its readings
summary: Settings → Liturgical Calendar: feasts with season, rank, color and date rule, and the readings and Gospel verses for Years A, B and C that services and the AI look up.
audience: [admin]
order: 120
contexts: [Settings/verse]
related: [Settings, Services, dialog:mass, Settings/servicetemplates, Archive]
---

{{ui:Liturgical Calendar}} is the table of feasts the app knows: each with its {{ui:Season}}, {{ui:Rank}}, liturgical {{ui:Color}}, a date rule, and the {{ui:Readings}} and Gospel verses for Years A, B and C. Services and the AI suggestions look up readings and Gospel verses here. Click a feast to edit all its fields; double-click a Gospel verse in the table to edit it in place. The filter {{ui:Incomplete}} shows the entries that still miss a reading.

<!-- more -->

## Who sees it

Everyone who can open Settings sees the table; adding, editing and deleting need the Admin right ("Not allowed" otherwise).

## The table

Entries are sorted by season (Advent, Christmas, Lent, Holy Week, Easter, Ordinary Time) and then by name. Each row shows the {{ui:Feast}} with its date code and color underneath, the {{ui:Season}}, the {{ui:Rank}} (Solemnity, Triduum, Feast, Sunday, Memorial, Optional Memorial, Commemoration, Special, Optional or Weekday), three chips A, B and C under {{ui:Readings}} that are green when that year is complete and red when something is missing (point at a chip to see what), and the three Gospel verses, "missing" where there is none.

- {{ui:Search}} looks through feast, date code, season, rank, color and every reading.
- The season filter row narrows to one season; {{ui:Incomplete}} shows only entries with a missing reading. The count says "245 of 310 entries".
- The second reading counts as required only for Sundays and for feasts that have one.

## Add or edit an entry

1. Choose {{ui:Add Entry}}, or click a feast's name or its pencil.
2. Enter the {{ui:Feast *}} (required: "Feast name is required"), choose {{ui:Season}}, {{ui:Rank}} and {{ui:Color}} (White, Green, Purple, Red, Rose, Gold).
3. Set the {{ui:Date Type}} and the matching {{ui:Date Code}}: {{ui:Fixed date}} as MM-DD (12-25), {{ui:Moveable (Easter/Advent based)}} as EASTER+49 or ADVENT-7, {{ui:Sunday in Ordinary Time}} as OT_WEEK_22, or {{ui:Weekday}} as OT_WEEK_14_5 or EASTER-23. The placeholder of the code field shows the format for the chosen type.
4. Fill in the {{ui:Readings}} grid: First Reading, Responsorial Psalm, Second Reading, Gospel and Gospel Verse for each of {{ui:Year A}}, {{ui:Year B}} and {{ui:Year C}}. Fields that are still missing are highlighted. {{ui:Copy Year A to empty B/C}} fills the empty fields of Years B and C from Year A ("4 fields filled from Year A").
5. Choose {{ui:Save}} or {{ui:Add Entry}}. The app confirms ""4th Sunday in Ordinary Time" saved".

### Edit a Gospel verse in place

Double-click a verse cell (or select it and press Enter), change the text, and press Enter to save or Escape to cancel; clicking elsewhere saves too. The app says "Gospel verse (Year A) updated" or "cleared".

## Delete an entry

The trash can is enabled only for a feast no service uses; otherwise the tooltip says "Used by 3 services (feast name)". Deleting asks "Delete "…"?" and warns: "Its readings and gospel verses will no longer be found for services. This cannot be undone."

## Where the calendar is used

- A service dialog shows the readings and the Gospel verse of its day from here, and a service can keep its own readings instead; see [Plan a Sunday Mass](/help/services/mass). The AI assistant's `update_service_readings` writes a service's own copy, never this table; see [What the AI assistant can and cannot do](/help/getting-started/ai-assistant).
- Date-specific recurring services resolve their movable feasts through this calendar; see [Recurring Services](/help/settings/recurring-services).
