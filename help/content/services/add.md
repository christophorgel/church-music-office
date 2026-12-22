---
title: Add a service and work in the service dialog
summary: Create a new service with Add Service, and learn how the dialog of a service is built: header, music pickers, readings, notes, attachments, saving, and who may change what.
audience: [staff, musician]
order: 20
contexts: [dialog:service]
related: [Services, Dashboard, Archive, Choir, Settings/servicetypes, Settings/modalbuilder, Settings/emails, dialog:mass, dialog:choir, dialog:funeral, dialog:wedding, dialog:lauds, dialog:vesper, dialog:tenebrae, dialog:lessons_carols, dialog:station_of_the_cross, dialog:concert, dialog:schoolservice, mobile:services]
---

Every service opens in a dialog of its own. Its header shows the date and time, the choirs that sing, a "?" for this help and × to close. Below are the sections of the service: the music, often a column with the readings, and notes. Each music field is a search box over the Archive; a 👁 shows the score. Changes are saved as you make them; {{ui:Save & Close}} saves what is left and closes. Which fields you see depends on the kind of service; see [Mass](/help/services/mass), [funeral](/help/services/funeral), [wedding](/help/services/wedding) and the other type pages. You need the Admin right to change anything; everyone else sees "View Only". Administrators create a service with {{ui:Add Service}}.

<!-- more -->

## Add a service

{{ui:Add Service}} in the toolbar of the Services tab opens the dialog "➕ Add New Service". Only administrators see the button; the server also refuses a new service from anyone without the Admin right.

1. Enter the {{ui:Date}} (month/day/year) and the {{ui:Time}}. The date is preset to today, or to the first day of the month you are looking at; the time to 10:00 AM.
2. Choose the {{ui:Type}} from {{ui:– Select Type –}}. The list holds the service types of {{church}}: {{list:service-types}}. The type decides which dialog the service gets afterwards (see [Settings, Service Types](/help/settings/service-types)).
3. Fill in what the type asks for (see below) and a {{ui:Notes}} text ("Internal notes...").
4. Choose {{ui:Create Service}}. The app answers "Service created successfully!" and the service appears in the list. {{ui:Cancel}} or × closes without saving.

The three fields marked * are required. If one is missing, the app says "Date is missing or invalid (use MM/DD/YYYY).", "Time is missing or invalid (use 12:30 PM or 14:30)." or "Type is required.".

What else the dialog shows depends on the type:

| Type | Shows |
| --- | --- |
| A Mass or another regular service | {{ui:Configuration}} with {{ui:With Choir}} and {{ui:No Rehearsal}}. With {{ui:With Choir}} ticked, {{ui:Choir(s)}} and {{ui:Warm-Up Time}} appear. A box above shows the feast of that day and its readings from the liturgical calendar; they are written to the new service. |
| Extra Service | {{ui:With Choir}} only, with {{ui:Choir(s)}} and {{ui:Warm-Up Time}} when ticked. |
| Concert | {{ui:With Choir}} and {{ui:Choir(s)}}; {{ui:Warm-Up Time}} is always shown. |
| Choir Rehearsal, Section Leader Rehearsal | {{ui:No Rehearsal}} and {{ui:Choir(s)}}, no warm-up. |
| Funeral, Wedding, School Mass and the other special kinds | None of these; only date, time, type and notes. |

The app helps with the choir: for a Mass it ticks {{ui:With Choir}} and picks the choir whose regular service falls on this weekday and time; for a rehearsal it picks the choirs that rehearse on that weekday and time, and a Section Leader Rehearsal always gets the "Section Leaders" group. You can change the choice in {{ui:Choir(s)}} ({{ui:– Select Choir(s) –}}). A rehearsal gets its end time from the rehearsal length of the first chosen choir (see [Manage choirs](/help/choirs/manage)). If the service type has a default cantor or organist in Settings, Service Types, they are assigned at once.

A new funeral, wedding or quinceañera opens its dialog right away, so you can go on with music and people. For the other kinds, open the service from the list.

## Open and close the dialog

Administrators open a service with the pencil in the Services tab, everyone else with a click on the row (see [Plan and look up the services of a month](/help/services/plan)). A service type without a dialog answers "This service type has no detail window. Assign cantor and organist directly in the list."

- The header shows the date and time of the service. For a Mass with choir it also shows the choir and the warm-up times, see below.
- {{ui:?}} ({{ui:Help for this form}}) opens this help as a strip under the header. It never touches your form; {{ui:Read the full article}} opens the manual. Escape or the × of the strip closes it.
- × or {{ui:Cancel}} closes the dialog. Field changes made so far are already saved (see [Saving](#saving)); {{ui:Save & Close}} saves what is still pending and closes.
- While the dialog is open, ↑ and ↓ move to the previous or next service of the list, as long as no field has the focus. The address bar carries `?service=<id>`, so you can send a link to this service.

Weekend Masses share one plan: the dialog of a Saturday Vigil or Sunday Mass is the dialog of the weekend's master Mass with a bar of all its Masses on the left. [Plan a Sunday Mass](/help/services/mass) explains it.

## The parts of the dialog

The dialog is built from a layout that administrators can change under Settings, Modal Builder (see [Build the dialog of a service type](/help/settings/modal-builder)). The type pages print the current layout of {{church}}. These are the kinds of fields and buttons that a layout can contain.

### Choirs and warm-up

Masses, rehearsals, concerts and some other kinds carry {{ui:Choir(s)}} in the header. Click it to tick the choirs or ensembles of this service; "None selected" means none. Each tick is saved at once ("Failed to save choir selection" if that fails). The list offers the groups that are marked as selectable for services under Choirs; when it holds both, "Choirs" and "Ensembles" are separate groups, and if only ensembles are chosen the field reads "Ensemble". In Masses and concerts a warm-up time field appears per chosen choir, left of {{ui:Choir(s)}}; leave the field to save it. If both the Church Choir and the Section Leaders sing, the fields are preset to 9:15 AM and 8:30 AM.

Which choir sings also decides what else the dialog shows: the choir fields, the choir suggestions, the "Schola PDF" and the One & Done invitation ([Mass](/help/services/mass)).

### Music fields

A music field is a search box. Click into it and type part of a title, a tune name or a composer; the matching pieces of the Archive appear, grouped by the kind of piece ("Hymn Tunes", "Choir", "Organ" …). Hymns with the same title and tune are one group that opens to show the hymnal and number of each edition; the pieces of a Mass setting stand under the setting's name; a ⭐ marks a collection that has editions, and "📚 Gather · p. 12" tells where a piece is printed. "No results" means no piece matches. Choose a line to set it; × ({{ui:Clear selection}}) empties the field.

Each field offers only what fits it: hymn fields show hymns and the choir or organ pieces tagged for that moment, the acclamation fields (Kyrie, Gloria, Holy, Mystery of Faith, Amen, Lamb of God) only the matching part of a Mass setting, funeral and wedding fields only pieces linked to funerals or weddings in the Archive. The archive page of a piece decides where it appears; see [Browse the Archive](/help/archive/browse).

- For a Sunday or feast, pieces that are linked to this day in the liturgical calendar come first: when you click into a field without typing, it says "Assigned to this Sunday — type to search everything" and lists only those. Start typing to search the whole category.
- Besides pieces, some fields offer a special choice, written between dashes: {{ui:— Spoken —}}, {{ui:— Omitted —}}, {{ui:— Improvisation —}} (prelude and postlude fields), {{ui:— Priest —}}, {{ui:No presentation}}. In Lent the Closing Hymn offers {{ui:No Closing Hymn — Depart in silence / organ music}}, on Good Friday the Offertory {{ui:— Silent —}}.
- 👁 next to the field opens the score of the chosen piece in a preview ("Please select a work first" if the field is empty). Double-click the field's name to open the piece in its archive dialog.
- Hover over the field's name to see when the piece was last sung in a Mass: "✓ never used", "⚠ last used 3 weeks ago (10/04/2026) · 2× in 12 mo." (yellow dot in the name), "last used on 03/15/2026", "✓ not used for 2+ year(s) (…)", and "also planned for 11/22/2026" when it is already set for a later Mass. Only hymns, choir, organ and other pieces are counted; Mass parts, psalms and acclamations repeat on purpose. Funerals and weddings show no such hints.
- A piece can be dragged into a field from the choir suggestions or the AI tunes panel; the app answers, for example, "\"Ave verum\" → Offertory – Choir".

Psalm and Gospel Acclamation fields are checked: the Psalm shows a yellow border with "No melody linked & no psalm text" when nothing is chosen and no psalm text is written, or "Missing: verses, Cantor PDF, Melody PDF" when the chosen setting lacks one of them; the Gospel Acclamation says "Missing: Alleluia Refrain, Cantor PDF". The ✏️ ({{ui:Edit psalm details}}, {{ui:Edit alleluia details}}) opens the piece in the Archive so you can complete it; see [Keep a psalm](/help/archive/psalm) and [Keep an alleluia](/help/archive/alleluia).

### Readings

Masses, Lauds and Vespers have a column "Readings". For a Mass it holds {{ui:1st Reading}}, {{ui:Psalm Text}}, {{ui:2nd Reading}}, {{ui:Gospel}}, {{ui:Gospel Verse}} and {{ui:Reading Number}}; Lauds and Vespers show fewer fields (see their pages). The readings are copied from the liturgical calendar when the service is made. You can change them for this service: a reading that differs from the calendar is marked, its tooltip shows "Calendar: …", and the row "Differs from the calendar" offers {{ui:Reset to calendar}}.

- {{ui:Gospel Verse}} belongs to the day as long as the readings are the calendar's: a change is saved in the liturgical calendar ("Gospel Verse saved for this day") and applies to every service of that day (tooltip "Saved in the liturgical calendar: applies to every service of this day"). With readings of its own, the service keeps its own verse ("Saved for this service only").
- {{ui:Reading Number}} is filled in from the parish's hymnal table for this Sunday; a number you type for a Sunday that has none yet is remembered for the next time.
- {{ui:AI Overview}} is a short text about the readings. Click the 🧠 ({{ui:Click to generate the AI overview}}) to write it; the app answers "AI overview created." When the readings change, the overview is removed and written again once you leave the readings. "No readings available to summarize yet." means the service has no readings. The 🧠 is only there for people who may use AI.
- {{ui:Readings (USCCB)}} opens the readings of the day on the USCCB website.

### Notes and attachments

- {{ui:Notes}} at the bottom is the note of this service. It is saved when you leave the field and appears in printouts and emails of the service.
- The Mass dialog also has a note that belongs to the occasion, not to the date: "Applies to: 3rd Sunday of Advent — every year" (or "Applies every year"). What you write there reappears on the same Sunday or feast next year. A service whose occasion the app cannot tell says "No liturgical occasion can be derived for this service.".
- The 📎 in the footer ({{ui:Attachments}}) opens a window over the dialog. "Generated sheet music" lists the PDFs that {{ui:PDF for Musicians}} or {{ui:Generate PDFs}} made for this service (see [Send the music to your musicians](/help/services/email-music)), one per role. "Recurring attachments" are files that belong to the occasion and come back every year; drop PDF, Word or ZIP files onto the zone or click it to choose them. The app answers "Attachment saved — appears every year on this occasion." A file of another type is refused with a message. ✕ ({{ui:Delete attachment}}) asks "This attachment will then disappear for ALL years of this occasion. Continue?". Funerals and weddings have no recurring attachments, only the generated sheet music. The number on the 📎 is the count of all attachments. The button exists in Masses, Lauds, Vespers, Tenebrae, funerals and weddings.

### Buttons

The footer and header carry the buttons the layout asks for. Some appear only for administrators, some only when the service has a choir.

| Button | Does |
| --- | --- |
| {{ui:Download All}} | Downloads a ZIP "Service-Music_2026-10-18.zip" (the date of the service): an overview sheet as number 1, then the chosen scores in liturgical order, the Gospel verse, psalm verses and texts. People with the access role Bulletin see it as {{ui:Download Bulletin}}: hymn tunes as usual, other pieces only with their Melody file, no choir scores. |
| {{ui:PDF for Musicians}} | Makes the PDFs for cantor, choir and organist and opens the email to the musicians. See [Send the music to your musicians](/help/services/email-music). |
| {{ui:Generate PDFs}} | Makes and stores the same PDFs without an email ("PDFs generated & saved: cantor, choir, organist"). They are then under 📎 and in the iPad app. |
| {{ui:Load Mass Setting}} | Fills the acclamations from a preset. [Mass](/help/services/mass). |
| {{ui:Schola PDF}}, {{ui:Invite One & Done Singers}}, {{ui:Print plan}}, {{ui:Email Couple}}, {{ui:Not responsible}} | Only in some layouts; see the type pages. |

Buttons that send emails are missing for people with the Admin limit "May not send emails"; buttons and fields that use AI are missing with the limit "May not use AI". The access role Bulletin sees {{ui:Download Bulletin}} and nothing else of these.

## Saving

Each field is saved as soon as you change it (a text field when you leave it); the app confirms "Changes saved" only for {{ui:Save & Close}}. Only the fields you changed are sent, so two people can work on one service without undoing each other.

- If someone else changed the same field while your dialog was open, the question "Changed by someone else" appears: for each field, choose {{ui:Theirs}} or {{ui:Yours}} and {{ui:Save}}; {{ui:Cancel}} keeps your values in the form without saving ("Not saved. Your changes are still in the form.").
- "👥 Anna Tester also has this open" at the top of the dialog tells who else has the service open. Nothing is locked; the check above protects the data.
- "This service has been deleted by someone else. Your change could not be saved." and "This service has been deleted." mean that the service is gone; the dialog closes.
- "Save failed: …" names a technical error; try again.

When you set a choir piece in a Mass or another service with a choir, the app also plans the rehearsals: a piece with a number of rehearsals in the Archive ("Rehearsals needed") is written into that many upcoming rehearsals of the choir before the service ("🎵 \"Ave verum\" added to 2 rehearsal(s): 10/22, 10/29"; "⚠ \"Ave verum\": only 1/3 rehearsals available before the date." if there are too few). A choir piece without that number asks "Rehearse this piece" with the number of rehearsals ({{ui:Schedule}} saves it on the piece for next time, {{ui:Cancel}} skips). If several choirs of the service rehearse, "Which rehearsals?" asks which choir ({{ui:All of them}}, {{ui:Don't schedule}}). Taking a choir piece out asks "Remove from rehearsals?" with {{ui:Remove from rehearsals}} and {{ui:Keep in rehearsals}}. Funerals, weddings and the rehearsal dialog itself do not plan rehearsals. See [Plan a choir rehearsal](/help/services/choir-rehearsal).

## Who may do what

- You need the Services right to open a service at all; which services you see is described in [Plan and look up the services of a month](/help/services/plan#who-sees-what).
- With the Admin right you can change every field, the choirs, notes and attachments, and use the email and PDF buttons.
- Without the Admin right the dialog opens as "View Only": every field is grayed, the clear × and the edit buttons are gone, {{ui:Cancel}} reads {{ui:Close}}, and the choir suggestions are not shown. {{ui:Download All}} works for looking at the music. The server refuses changes from such an account anyway.
- The Admin limit "May not delete services" changes nothing in the dialog: deleting is done with the trash can in the list, and it is missing for such an administrator. The server answers "You may not delete services." if it is tried another way.
- Administrators can check what a person sees with {{ui:User View}} in the Services tab; the dialog then opens as for that person.
