---
title: Plan the School Masses
summary: The School Mass tab: the School Masses of a month, adding one, and the School Mass form with its hymns, Mass parts, psalm and acclamation.
audience: [staff, musician]
order: 40
contexts: [Schoolservice, dialog:schoolservice]
related: [Services, dialog:service, dialog:mass, Settings/general, Settings/servicetemplates]
---

{{ui:School Mass}} lists the School Masses of one month: day, date, time, feast and notes. {{ui:Add School Mass}} creates one with date, time and notes; clicking a row opens the School Mass form, where you choose the music slot by slot: Opening Hymn, Gloria, Gospel Acclamation, Kyrie, Psalm, Offertory Hymn, Mystery of Faith, Lamb of God, Closing Hymn, Holy, Amen and Communion Hymn, plus notes and extra readings. The hymn slots offer the school hymnal and the psalm slot the school's psalm collection, as set under General.

<!-- more -->

## Who sees it

The tab needs the School Mass access right. People with that right can add, change and delete School Masses, even without the Admin right; the server only lets them touch services of the School Mass type. Administrators can do the same from the Services tab, where School Masses appear as well.

## The month

Choose {{ui:Month}} and {{ui:Year}} in the toolbar, or {{ui:Current}} for this month. The table shows {{ui:Day}}, {{ui:Date}}, {{ui:Time}}, {{ui:Feast}} and {{ui:Notes}} of each School Mass; when there is none it says "No School Masses found for this month." The month is part of the address, so a link to it can be shared.

## Add a School Mass

1. Choose {{ui:Add School Mass}}.
2. Enter {{ui:Date *}} and {{ui:Time *}}, and {{ui:Notes}} if you like.
3. Choose {{ui:Create School Mass}} ("School Mass created!").

The Mass then appears in the month's table and in Services. School Masses can also be created in bulk by the plan generator from a recurring service of the School Mass type; see [Generate the plan](/help/services/generate) and [Recurring Services](/help/settings/recurring-services).

## The School Mass form

The pencil in a row, or the row itself, opens the form; its general handling (sections, music pickers, saving, the "?" help) is described in [Add a service and work in the service dialog](/help/services/add). The form has these sections and fields as laid out for this church:

{{list:dialog-fields:schoolservice}}

What is particular to the School Mass:

- The hymn slots (Opening, Offertory, Communion and Closing Hymn) offer only the hymnal chosen under General, {{ui:School Mass: hymnal}}, plus pieces with the occasion "School Service"; the {{ui:Psalm}} slot offers only the collection chosen under {{ui:School Mass: responsorial psalm collection}}. Without those settings, all hymns and psalms are offered. A piece already chosen on a service always stays selectable. See [Set up the church, its contacts and defaults](/help/settings/general#music-defaults).
- New School Masses created by the plan generator start with the Gloria default ("Omitted", "Spoken" or none) and the Gospel Acclamation default from the same card. Existing Masses are never changed by a change of the defaults.
- The music of a School Mass goes to the organist with the email template "PDF for Organist"; see [Email the music and the schedule](/help/services/email-music).

## Delete a School Mass

The trash can in a row asks "Are you sure you want to delete this School Mass?" and removes the Mass ("Service deleted from server and cache").
