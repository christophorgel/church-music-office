---
title: Set up the church, its contacts and defaults
summary: Settings → General: church details, contacts, School Mass defaults, the planning period, default fees, the parish calendar scan and the AI key.
audience: [admin]
order: 10
contexts: [Settings/general]
related: [Settings, Settings/users, Settings/timesheets, Schoolservice, AbsencesChoir, Services]
---

{{ui:General}} holds the details the whole app uses: the church's name, address and phone, who the contacts are (priest, office, music director, coordinators), the {{ui:Admin email}}, the defaults for new School Masses, the {{ui:Planning period}}, the default fees for payroll, the parish calendar scan and the parish's Anthropic key for the AI features. Every change is saved as soon as you leave the field; "Saving…" and then "Saved" appear next to it.

<!-- more -->

## How saving works

There is no Save button on this page. A text field is saved when you leave it or press Enter; a list or a switch is saved at once. Next to the field you see "Saving…", then "Saved" for a moment. If something goes wrong, the field shows "Not saved" and a message names the setting, for example "Church phone could not be saved. Please try again."

You need the Admin right to change anything here. The AI card can be seen by administrators only ("Only admins can see and change the AI key." otherwise).

## Church info

{{ui:Full name}}, {{ui:Address}} and {{ui:Phone}} are "Shown in email footers, PDFs and the app header."

## Contacts

The lists offer the active users who are marked as Staff (see [Manage users](/help/settings/users)). For {{ui:Priest}}, {{ui:Office}}, {{ui:Music Office Assistant}} and {{ui:Funeral coordinator}} you can tick {{ui:Choose from all active users}} to pick someone who is not staff. These contacts appear in emails, PDFs and service details.

- {{ui:Music Director}} and {{ui:Music Director title}} (for example "Director of Worship & Sacred Music"). Choosing the music director also stores their name for emails and PDFs and, only while the admin email is still empty, fills that in with their address.
- {{ui:Admin email}} is required. It "Receives absence and payment requests and appears on the choir schedule and in One & Done invitations." It cannot be emptied ("The admin email cannot be empty."), and it must be a valid address ("Invalid email"). When it differs from the music director's address, a hint says so and offers {{ui:Use it as admin email}}.
- {{ui:Advertising}}, {{ui:Principal organist}} and {{ui:Liturgical coordinator}} are chosen from staff only.

Choose "– None –" to clear a contact. A stored contact who is no longer staff or no longer active stays in the list, marked "(not staff)" or "(inactive)".

## Music defaults

Defaults for School Masses newly created by the plan generator (see [Generate the plan](/help/services/generate)). Existing services are never changed.

- {{ui:School Mass: responsorial psalm collection}}: "Only pieces from this collection are offered in the Psalm slot." The list holds the psalm collections of the Archive that have pieces inside them, with their count. "All psalms (no restriction)" lifts the limit.
- {{ui:School Mass: hymnal}}: the hymn slots of a School Mass then offer only this hymnal plus pieces with the occasion "School Service". "All hymns (no restriction)" lifts the limit.
- {{ui:School Mass: Gloria default}}: "No default", "Omitted" or "Spoken".
- {{ui:School Mass: Gospel Acclamation default}}: one of the Alleluia settings in the Archive, or "No default".

A piece already chosen on a service always stays selectable. See [Plan the School Mass](/help/services/school-mass).

## Planning period

{{ui:Start}} and {{ui:End}} of the current planning period. "Absence requests, the Dashboard and the cantor and choir schedules (Services → Download schedule) cover this period." See [Absences](/help/choirs/absences) and [Printouts and downloads](/help/services/exports).

## Payroll

Default fees in US dollars for the lines payroll creates: section leader per service and per rehearsal, cantor per service, organist per service and per rehearsal. A fee entered on a person (Users → Payroll) wins over the default; enter 0 there for someone who is not paid. A cantor or organist default of 0 means the parish does not pay that role at all; section leaders who cantor a service without choir are still paid their section leader service fee. Staff members are not paid through payroll, and weddings, funerals and quinceañeras never appear in it.

{{ui:Cantor & organist pay starts on}}: services before this date get no cantor or organist payroll lines; leave it empty for no start date. The pay periods and event codes themselves are set under [Payroll & Timesheets](/help/settings/payroll).

## PDF output

What goes into the generated Choir PDF is set for each choir and ensemble under Choir → Edit group → Choir PDF (see [Manage your choirs](/help/choirs/manage)). Cantor and Organist PDFs always contain everything. This card only says so; it has no switches of its own.

## System

{{ui:Parish calendar sync}}: "Funerals and weddings from the parish calendar are added automatically every day at 5:30 AM and announced via the bell." {{ui:Open preview}} opens the {{ui:⛪ Parish Calendar Scan}}, which reads the parish's public calendar for the next 365 days and lists each funeral, wedding Mass and quinceañera it finds with date, time, type and name, marked "NEW — would be created" or "already scheduled". {{ui:↻ Reload}} fetches the calendar again (about a minute). The preview only shows; the daily job does the creating, by these rules: "Funeral(s)" becomes a Funeral, a "Wedding" on a Saturday in C-Main (not an anniversary) a Wedding Mass, "Quinceaneras" in C-Main (not a rehearsal) a Quinceañera, "Baptisms" on a Sunday at 2:00 PM a Baptism with the cantor and organist set as defaults on its service type. A wedding that was taken from the parish calendar and is no longer there is deleted from Services, and the bell says so. A funeral or baptism that disappears from the calendar stays: the bell reports it once and Services shows it grayed out with "No longer in the parish calendar" until you delete it or it is back in the calendar. All-day entries such as "No Funerals" are never taken as a funeral; the name in the title becomes the name of the deceased.

## AI (Claude)

The AI features (assistant, suggestions, sheet music analysis, insights) run on Claude. The card says what the AI runs on right now: "Using the parish's Anthropic key …", "No parish key yet. AI currently runs on a temporary account (AWS Bedrock) that can be switched off at any time — please add a key.", or "AI is switched off: no API key is set."

1. Create a key at console.anthropic.com.
2. Paste it into {{ui:Anthropic API key}} (or {{ui:Replace API key}} when one is stored) and choose {{ui:Save & test}}. The key is checked with Anthropic before it is saved. It is stored on the server only and never shown again; afterwards the card shows it masked, with the date and the person who saved it.
3. {{ui:Test connection}} checks the stored key again ("Connection to Claude works." or "Anthropic says: …").
4. {{ui:Remove key}} takes it out after "Remove the parish Anthropic key? AI features stop working unless another account is configured on the server."

What the assistant can do with it is described in [What the AI assistant can and cannot do](/help/getting-started/ai-assistant).
