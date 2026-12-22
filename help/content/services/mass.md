---
title: Plan a Sunday Mass
summary: The dialog of a Mass: the music of the whole weekend in one plan, the bar of its Masses, Mass settings, readings, choir suggestions, feast-day fields, Schola PDF and the One & Done invitation.
audience: [staff, musician]
order: 30
contexts: [dialog:mass]
related: [Services, Dashboard, Archive, Choir, Settings/modalbuilder, Settings/general, Settings/emails, Settings/automation, dialog:service, dialog:schoolservice, dialog:archive-psalm, dialog:archive-alleluia, dialog:archive-liturgy]
---

A Mass opens in the "Sunday Mass" layout: the fields of the Mass in liturgical order under "Music Selection", the readings on the right, and the notes. The Masses of a weekend share one plan: the dialog belongs to the first Mass (the Saturday Vigil) and a bar on the left lists all Masses of the weekend, so a Mass with a choir can carry its own choir piece while the rest comes from the master. Fields change with the day: Easter Vigil, Holy Thursday, Good Friday, Christmas and Ash Wednesday bring their own. {{ui:Load Mass Setting}} fills the acclamations at once. How fields, saving and buttons work in general is in [Add a service](/help/services/add).

<!-- more -->

## The fields

The fields of the Mass dialog, as {{church}} has laid them out:

{{list:dialog-fields:mass}}

Not all of them are shown at once. The layout shows a field only on the days it belongs to:

| Day | Fields |
| --- | --- |
| Every Sunday | Processional, Introit, Opening Hymn, Kyrie, Gloria, Children's Dismissal, Psalm, Gospel Acclamation, OCIA Dismissal, Offertory, Offertory – Choir, Holy, Mystery of Faith, Amen, Lamb of God, Communion Hymn, Choir Anthem (after Communion), Closing Hymn, Recessional |
| Sundays of Easter (Easter Sunday to Pentecost) | {{ui:Sprinkling Rite}} instead of {{ui:Kyrie}} |
| Easter Sunday, Pentecost, Corpus Christi, Our Lady of Sorrows | {{ui:Sequence}} |
| Ash Wednesday | {{ui:Distribution of Ashes}}; no dismissals |
| Christmas | {{ui:Proclamation of the Birth of Christ}}, {{ui:Hymn after Communion}}; no Introit, Kyrie or dismissals |
| Holy Thursday | {{ui:Presentation of the Holy Oils}}, {{ui:Washing of the Feet 1}} to 3, {{ui:Universal Prayers}}, {{ui:Processional Hymn 1}} to 4, {{ui:Tantum Ergo}}; no Kyrie, Closing Hymn or Recessional |
| Good Friday | {{ui:Passion}}, {{ui:Showing of the Holy Cross}}, {{ui:Adoration of the Holy Cross 1}} to 4; no Processional, Introit, Opening Hymn, Kyrie, Gloria, Offertory – Choir, acclamations, Closing Hymn or Recessional |
| Easter Vigil | {{ui:Psalm 1}} to 3, {{ui:Gloria}}, {{ui:Solemn Alleluia}}, {{ui:Litany of the Saints}}, {{ui:Blessing of the Water}}, {{ui:Rite of Baptism}}, {{ui:Sprinkling Rite}}, {{ui:Hymn}} instead of the usual fields before the Offertory |

The day is the liturgical day of the Mass; a Saturday evening Mass counts as its Sunday.

Some fields have their own rules:

- {{ui:Introit}}: when the Schola sings at this Mass, the field shows the Gregorian chants of the day grouped as "🎼 Schola · 21st Sunday in Ordinary Time", and only those. Psalm, Gospel Acclamation, Offertory and Communion Hymn add the Schola's chants to their list as well.
- {{ui:Children's Dismissal}} and {{ui:OCIA Dismissal}} are shown only for the 8:30 AM Mass of the weekend. They offer the pieces marked as dismissals in the Archive (see [Keep a dismissal](/help/archive/dismissal)): {{ui:— No Dismissal —}} means not decided, "–" means no dismissal at this Mass.
- {{ui:Offertory}} and {{ui:Offertory – Choir}}: at a weekend there is one {{ui:Offertory}} field for all Masses. Under it stands "Hymn Tune" for a Mass without choir and "Hymn Tune or choir piece" for the choir's Mass; the choir's piece is entered at the choir's Mass (see below).
- {{ui:Choir Anthem (after Communion)}} is hidden until it has a piece. {{ui:+ Choir Anthem after Communion}} shows the field; it exists only at a Mass with choir.
- The acclamation fields show only the matching part of a Mass setting; in the list they stand under the setting's name.
- {{ui:Closing Hymn}} in Lent offers {{ui:No Closing Hymn — Depart in silence / organ music}}; the Offertory on Good Friday offers {{ui:— Silent —}}.

The yellow checks of the Psalm and Gospel Acclamation and the "last used" hints are described in [Add a service](/help/services/add#music-fields).

## The Masses of a weekend

The bar "Masses" at the left lists the Masses of the weekend in order, each with its day and time. The first is marked {{ui:Master}} ("Entries here apply to all Masses of the weekend — unless a Mass has its own entry"); a Mass with a choir shows "🎵 Choir" (or "🎸 Ensemble"). Click a Mass to see it: the header shows its date and time, {{ui:Choir(s)}} and the warm-up fields belong to that Mass, and the music fields show what that Mass sings.

- A Mass takes every field from the master unless it has an entry of its own. Pick a piece while a Mass other than the master is selected and only this Mass gets it; the field is then tagged "only this Mass ×". Clear a field that the master fills and the Mass is tagged "empty here ×": the master's piece is deliberately not used. Click the tag to use the master's entry again ("Uses the Master entry again").
- The choir's pieces ({{ui:Offertory}} at the choir's Mass, {{ui:Choir Anthem (after Communion)}}) always belong to the Mass where the choir sings, never to the master.
- Choir suggestions, the warm-up fields and the One & Done invitation follow the selected Mass.
- {{ui:Download All}} and the overview sheet of the emails cover the whole weekend: the master's plan is the standard, and what a Mass does differently is listed under it.

Ash Wednesday and Christmas work the same way without the bar: all Masses of the day open the dialog of the main Mass (Ash Wednesday 7:30 PM, Christmas the midnight Mass). [Plan and look up the services of a month](/help/services/plan#open-a-service) tells which pencil opens the weekend.

## Load a Mass setting

{{ui:Load Mass Setting}} in the header (administrators) opens "🎵 Load Mass Setting" with the parish's presets ("Select a preset to fill all Mass parts at once"). Each card names the setting and the parts it brings: Kyrie, Gloria, Holy, Mystery, Amen, Agnus, Alleluia, Lenten Accl. Click a card to fill {{ui:Kyrie}}, {{ui:Gloria}}, {{ui:Holy}}, {{ui:Mystery of Faith}}, {{ui:Amen}} and {{ui:Lamb of God}}; the app answers, for example, "Mass of Renewal applied". The Gospel Acclamation of the setting (in Lent its Lenten acclamation) is filled in only when the field is still empty. Under "Default Memorial Acclamation:" choose {{ui:A}}, {{ui:B}} or {{ui:C}} to decide which Mystery of Faith every setting uses ("Memorial Acclamation B is now the default"). "No Mass Settings found" means no preset exists yet; presets are kept in the Archive under Liturgy (Mass Settings), see [Keep a liturgical piece](/help/archive/liturgy).

## Choir suggestions

For a Mass with a choir, a column "Choir Suggestions" on the right lists the choir pieces the Archive links to this Sunday or feast ("3rd Sunday of Advent · Year A"). Click the title to fold or unfold the column. Each card has 👁 ({{ui:Show sheet music (PDF)}}), ⠿ to drag the piece onto a choir field ({{ui:Drag onto a choir slot}}), 👍 ({{ui:Good}}), 👎 ({{ui:Don't suggest again}}) and 🚫 ({{ui:Doesn't fit this occasion — removes the liturgical calendar link for this occasion}}). Pieces from one collection are folded under the collection's name. "No curated choir pieces for this Sunday." means the Archive links nothing to this day; "Suggestions unavailable" that the suggestions could not be loaded. For the One & Done choir the column reads "One & Done Repertoire" and lists every piece marked One & Done in the Archive. A Mass without choir shows "Choir suggestions appear only for Masses with choir."; in a view-only dialog the column is not shown.

## Readings and notes

The column "Readings" holds {{ui:1st Reading}}, {{ui:Psalm Text}}, {{ui:2nd Reading}}, {{ui:Gospel}}, {{ui:Gospel Verse}}, {{ui:Reading Number}}, the {{ui:AI Overview}} and {{ui:Readings (USCCB)}}; how they work is in [Add a service](/help/services/add#readings). Under the readings the Mass has the {{ui:Notes}} of the occasion: "Applies to: 3rd Sunday of Advent — every year" marks that this note comes back every year on this Sunday or feast. The notes of a single date are the service's own notes field in other layouts; the Mass layout of {{church}} has no such field unless it was added in the Modal Builder.

## Buttons of the Mass dialog

- {{ui:Choir(s)}} and the warm-up fields in the header (administrators).
- {{ui:Load Mass Setting}} (administrators), see above.
- {{ui:Download All}}, {{ui:PDF for Musicians}} and {{ui:Generate PDFs}}; see [Send the music to your musicians](/help/services/email-music). Sending the PDFs marks the music of the whole weekend as sent in the list.
- {{ui:Schola PDF}} ({{ui:One clean PDF of the Gregorian chants the Schola sings}}): only when the Schola is among the choirs of the Mass. It opens one PDF with the Gregorian chants chosen in Introit, Offertory – Choir, Gospel Acclamation, Offertory and Communion.
- {{ui:Invite One & Done Singers}}: shown in the music section when the One & Done choir, a choir that sings only on certain Sundays of the month, is assigned to one of the weekend's Masses (administrators). It opens an email to the members of the choirs set under Settings, Email Templates, "One & Done Choir", with the date, time, warm-up and music of that Mass. "No recipient choirs configured. Set them in Settings → Email Templates → One & Done." means the recipients are not set yet. The automatic invitation drafts 14 and 7 days before such a Mass are made under [Settings, Automations](/help/settings/automations).
- 📎 ({{ui:Attachments}}): the generated sheet music and the files that return every year on this occasion; see [Add a service](/help/services/add#notes-and-attachments).

## Who may change a Mass

Administrators change everything. Everyone with the Services right who may see the Mass opens it as "View Only"; the choir suggestions, {{ui:Load Mass Setting}}, the choir picker and the invitation are then not available, {{ui:Download All}} is. Access rules are in [Add a service](/help/services/add#who-may-do-what).
