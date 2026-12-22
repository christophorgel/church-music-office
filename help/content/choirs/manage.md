---
title: Manage your choirs, ensembles and groups
summary: The Choirs area: pick a choir, see its schedule and members, set it up, print lists and tags, email the schedule, and use the substitute, phone and birthday reports.
audience: [staff, musician]
order: 10
contexts: [Choir]
related: [Dashboard, Services, AbsencesChoir, Todo, Settings/users, dialog:choir]
---

Choirs lists every choir, ensemble and group of {{church}}. Pick one with the name at the top of the page; its page shows when it rehearses and sings, who leads it, and its members by voice part. From here you open the [journal](/help/choirs/journal), the [practice page](/help/choirs/practice-page) and the [seating chart](/help/choirs/seating-chart), print a {{ui:Choir List}}, {{ui:Name Tags}} or {{ui:Labels}}, and send the schedule with {{ui:Email Schedule}}. The same menu holds the {{ui:Substitute Pool}}, the {{ui:Phone List}} and the {{ui:Birthdays}}. You need the Choir right to see this area. Without the Admin right you can look but not change anything.

<!-- more -->

## Find your way

The area opens on "Church Choir" (or, if there is none, on the first choir by name). Click the name at the top to switch. The list is in sections: Choirs, Ensembles, Groups, Substitutes ({{ui:Substitute Pool}}) and Reports ({{ui:Phone List}}, {{ui:Birthdays}}). The address in the browser follows your choice, so a link like `#/Choir/12` opens that choir again.

If no choir is selected, the page says "Select a Choir". {{ui:Add Choir}} is always in the header, even on the reports.

## A choir's page

Under the name you see the service day and time with its rhythm (for example "Sunday at 10:30 AM (Weekly)" or "On Demand"), the rehearsal day and time, the number of active members, and the leadership ("Director", "Assistant", "Accompanist") when it is set up.

The members are grouped by voice: {{ui:Soprano}}, {{ui:Alto}}, {{ui:Tenor}} and {{ui:Bass}}. The groups start folded; click a voice header to open it (Soprano and Alto open together, Tenor and Bass together). Below them:

- {{ui:Instruments & other roles}}: members without a voice part who have a role in the group, for example an instrument.
- {{ui:Unassigned}}: members without a voice part and without a role.
- {{ui:Inactive Members}}: members who are paused. Click the header to open the list.
- {{ui:Quick Contact}}: click the header to open a {{ui:Phone List}} or {{ui:Email List}} of the active members with tap-to-call and mail links. 💬 next to a number opens the Messages app to send that person a text.

How to add, pause and edit the people is in [Add and manage choir members](/help/choirs/members).

### The buttons

| Button | What it does |
| --- | --- |
| {{ui:Add Choir}} | Opens the "New Choir" dialog (see below). |
| {{ui:Journal}} | Notes after rehearsals and services: [Keep a journal](/help/choirs/journal). |
| {{ui:Practice}} | The members' practice page. Shown only when "Practice page for members" is switched on for this choir: [Give your choir a practice page](/help/choirs/practice-page). Ensembles have no practice page. |
| {{ui:Seating}} | The seating chart: [Arrange the seating chart](/help/choirs/seating-chart). Not for ensembles. |
| {{ui:Choir List}} (ensembles: {{ui:Member List}}) | Downloads a PDF "Member Directory" of the active members, grouped by voice, with voice, phone and email. Section leaders are marked "(SL)". |
| {{ui:Name Tags}} | Downloads a PDF with one landscape page per active member: the name in large print and the voice below it. |
| {{ui:Labels}} | Prints the members' names on a 30-label sheet: [Print name labels](/help/choirs/members#print-name-labels). |
| {{ui:Email Schedule}} | Emails the choir schedule as a PDF to the members (see below). |
| {{ui:Edit}} | Opens the choir's settings. |
| {{ui:Add Member}} | Adds existing users to the choir: [Add members](/help/choirs/members#add-members). |

Without active members, {{ui:Name Tags}} and {{ui:Labels}} answer "No active members in this choir".

## Ensembles and groups

A choir of type {{ui:Ensemble}} (for example a parish ensemble) shows its members under "Vocals" and "Instruments" instead of voice parts, by their role in the group. A member without a role is listed under "No role yet" with the hint to add the instrument or what they sing with {{ui:+ Role}}. Ensembles have no {{ui:Seating}} and no {{ui:Practice}} button, and the list PDF is called {{ui:Member List}}.

Two names are treated as groups, not choirs: "Priests" and "Music Groups". Their pages show a flat list of members with {{ui:Edit}} and {{ui:Add Member}} only.

## Add or edit a choir

Choose {{ui:Add Choir}}, or {{ui:Edit}} on a choir's page. The dialog header takes the choir's color.

| Field | Meaning |
| --- | --- |
| {{ui:Name}} | Required. "Please enter a choir name" appears if it is empty. |
| {{ui:Type}} | {{ui:Choir}} or {{ui:Ensemble}}. |
| {{ui:Color}} | The color of the choir everywhere in the app and on its PDFs. |
| {{ui:Description}} | Optional. |
| {{ui:Rehearsal}} | {{ui:Weekly}} with {{ui:Day}}, {{ui:Time}} and {{ui:Length}}, or {{ui:On Demand}}. The length (30 minutes to 4 hours) becomes the end time of new rehearsals and the basis of the timesheets. |
| {{ui:Service}} | {{ui:Every Week}}, {{ui:1st of Month}} to {{ui:4th of Month}}, or {{ui:On Demand}}, with {{ui:Day}}, {{ui:Time}} and {{ui:Warm-Up}} time. |
| {{ui:Warm-up location}} | Where the choir warms up. Empty means where the service is. {{ui:Location exceptions}} takes one line per day, for example `11/15/2026 = Church`. |
| {{ui:Season}} | {{ui:Start}} and {{ui:End}} of the choir season for the plan generator, or {{ui:No Season (year-round)}}. |
| {{ui:Selectable for services}} | Whether the choir can be chosen in a service. New choirs have it on. |
| {{ui:Practice page for members}} | Switches the practice page on and shows the {{ui:Practice}} button. Saving this switch needs the Admin right ("Could not save the practice page switch (admin only)."). |
| {{ui:Pay per service ($)}}, {{ui:Account (check request)}}, {{ui:Class (check request)}} | For members paid per service: the rate, and the account from the chart of accounts and the class for their check requests. Empty means the person's own pay code and the accounts from the timesheet settings. |
| {{ui:Choir PDF: printed for this group}} | What goes into this choir's folder when the music PDFs are generated: {{ui:Acclamations}}, {{ui:Choir piece}}, {{ui:Children's dismissal}}, {{ui:OCIA dismissal}}. Cantor and organist PDFs always contain everything. A new choir starts with the parish-wide setting. |

{{ui:Save Choir}} saves ("Choir created" or "Choir updated"). {{ui:Cancel}} closes without saving.

### Two choirs on the same day and time

When you save a service day and time that another choir already has:

- Same rhythm (for example both every Sunday at 10:30 AM): the app refuses with "… already sings every Sunday at 10:30 AM." and "Two choirs cannot share the same schedule." Change the day, time or rhythm.
- Different rhythm (one weekly, one on the 2nd Sunday): the app asks "Schedule Overlap" and tells you which choir sings instead on those weeks. {{ui:Save Anyway}} keeps it.

### Choir leadership

Administrators see {{ui:Choir leadership}} in the dialog. {{ui:+ Add person}} adds a row with the person, their function (Director, Assistant, Accompanist), a pay code and the extra minutes before and after rehearsals and Masses. Every rehearsal and service of the choir then goes on that person's timesheet, except cancelled rehearsals and approved absences. A person marked as staff is paid by salary; the row says "Staff — paid by salary, not through timesheets." The names appear under the choir's name on its page.

### Delete a choir

In the edit dialog choose {{ui:Delete}}. The app asks `Delete "Name"?` and warns "This action cannot be undone." and, if the choir has members, that they will be removed from this choir. The members themselves stay as users. Confirm with {{ui:Delete}}.

## Reports

- {{ui:Substitute Pool}}: the substitute singers by voice, with fee, contact links and whether you have heard them sing. See [Substitutes](/help/choirs/members#substitutes).
- {{ui:Phone List}}: every person who is in any choir or group, with phone, email and the column {{ui:Choir(s)}}, sorted by last name.
- {{ui:Birthdays}}: the members with a birthday on record, the next birthdays first and past ones at the end. Today's birthday is marked "Today!". Birthdays are entered in the person's account.

## Email the schedule

{{ui:Email Schedule}} sends the choir's schedule as a PDF to all members of this choir who have an email address, including paused members (not deactivated accounts).

1. Choose {{ui:Email Schedule}}. The dialog "Email Schedule" asks {{ui:SEND UNTIL END OF:}} with a choice of months; the schedule always starts today.
2. Choose {{ui:Continue}}. The app builds the PDF and opens the email window with the recipients, the subject from the email template "Choir Schedule" and the PDF attached.
3. Check the text and choose {{ui:Send email}}.

"No email addresses found for …" means nobody in the choir has an email address. The template's subject and text are set under Settings, Email Templates: see [Email templates](/help/settings/email-templates).

## Who may do what

- You need the Choir right to see Choirs. Office roles see it for looking.
- Changing a choir, its members, substitutes and the practice page switch needs the Admin right. The buttons are still shown without it, but saving fails ("Failed to save choir", "Failed to add members").
- Choir leadership, pay rates and the {{ui:Payment}} tab of a member are for administrators only.
- The journal, the practice page settings and the seating chart have their own rules; see their pages.
