---
title: Plan and look up the services of a month
summary: The Services tab month by month: move between months, filter the list, read a row, assign cantor and organist, open a service, and add meetings and day infos.
audience: [staff, musician]
order: 10
contexts: [Services]
related: [Dashboard, Choir, AbsencesChoir, Settings/servicetemplates, Settings/general, dialog:service, dialog:mass, mobile:services]
---

The Services tab is the parish's service plan, one month at a time. It lists Masses, rehearsals, funerals, weddings, concerts and school Masses together with meetings, events and day infos, grouped by week. Use ‹ and › or click the month name to change the month, the filter buttons to narrow the list, and {{ui:👤 Mine}} to see only what you take part in. Administrators assign the cantor and organist right in the list, open a service with the pencil, and add services with {{ui:Add Service}}. Everyone else clicks a row to look at a service. You need the Services right to see this area. Without the Admin right you can look but not change anything.

<!-- more -->

## Who sees what

- You need the Services right to see the tab at all.
- With the Admin right you see every service and can change everything: assign people, edit, add and delete services, add day infos, generate the plan and send schedules.
- An administrator with the Admin limit "May not delete services" sees no trash can. The server refuses the deletion too ("You may not delete services.").
- The access role Office Admin sees every service, the tasks bar and the attendance counters, but only for looking.
- Staff (the Staff role on the account) see all Masses and services, such as a Remembrance Mass or Vespers, even without a choir, but not rehearsals, funerals, weddings or concerts they are not part of. For them the filter buttons, {{ui:Download Schedule}} and {{ui:🖨 Overview PDF}} are hidden, and the eye (👁, {{ui:Open}}) at a weekend's main Mass opens the plan for looking.
- Everyone else sees the services where they are the cantor and the services and rehearsals of the choirs they belong to.

Administrators can check what another person sees: tick {{ui:User View}} at the right of the filter bar and pick a name in the list ({{ui:– All Users –}} shows a person without choirs). The list then behaves as for that person, and nothing can be changed while the box is ticked.

## Change the month and the view

- ‹ ({{ui:Previous month}}) and › ({{ui:Next month}}) step one month back or forward.
- Click the month name ({{ui:Choose month}}) to open a month picker: twelve months of one year, with ‹ and › ({{ui:Previous year}}, {{ui:Next year}}) for other years. Months that already have services are marked, and the number of services is in the tooltip ("12 services" or "No services").
- {{ui:Show Past}} shows the days of the month that are already over. When you open an earlier month, it is ticked for you; in the current and later months it is off.
- The two icons left of {{ui:👤 Mine}} switch between the list ({{ui:Table View}}) and a month calendar ({{ui:Calendar View}}). In the calendar every day shows up to three entries, such as "9:30 AM Mass", "7:15 PM Rehearsal" or "No Rehearsal"; "+2 more" switches back to the list. Click an entry to open the service.

The address of the tab carries the month and the view, for example `#/Services/2026-11?view=calendar`. A link with `&service=<id>` opens that service on its month; if you may not see it, the app says "The linked service could not be found."

## Filter the list

The filter bar above the list has one button per kind of service: {{ui:All}}, {{ui:Rehearsals}}, {{ui:Masses}}, {{ui:School Mass}}, {{ui:Funeral}}, {{ui:Wedding}}, {{ui:Concerts}} and {{ui:Meetings}}. {{ui:Meetings}} shows only meetings, events and deadlines; all other buttons show only services. The filter also applies to the calendar view and to the arrow-key navigation described below.

To the right:

- {{ui:👤 Mine}} keeps only the services you take part in: as cantor, organist or additional musician, or with a choir you sing in or lead. It is the same selection the calendar feed uses (see [Printouts, downloads and the calendar feed](/help/services/exports)).
- {{ui:👁 Show ▾}} opens "Show in the list", where you can hide whole kinds of rows: {{ui:Meetings}}, {{ui:Events}}, {{ui:Payroll deadlines}}, {{ui:Auditions (admins)}}, {{ui:Concerts (outside groups)}}, {{ui:Day infos (e.g. Office Closed)}}, {{ui:Birthdays (choirs you lead)}} and {{ui:Feast days without a service}}. The choice is "Saved for you on every device", and the button then reads, for example, "👁 Show · 2 hidden ▾". If a kind cannot be saved, the app says "Could not save this setting".

## The tasks bar

Administrators and Office Admins see a bar above the list with four counters: "to confirm" (past services whose attendance still has to be confirmed, in any month), "cantors missing", "organists missing" (upcoming services of this month without a person and without "— None —") and "absence requests" (upcoming services with pending requests). Click a counter to show only those services; click it again or {{ui:Show all}} to go back. While "to confirm" is on and other months have open confirmations, a button such as "3 more in Nov →" jumps there. The bar is not shown in the calendar view.

## Read the list

The list is grouped by week. Each week starts with a row {{ui:Week of}} followed by the Sunday's date, the Sunday's feast, its liturgical color as a dot and, for solemnities and feasts, its rank. Everything from Saturday 4 PM through Sunday (the Masses, and also a Remembrance Mass, a baptism or a rehearsal on those days) forms a {{ui:Weekend}} block in order of time that you can fold and unfold by clicking its row; folded, it shows how many Masses it holds and how many are "to confirm" or "with gaps". A date is printed only once per day.

The columns are {{ui:Date}}, {{ui:Time}}, {{ui:Service}}, {{ui:Cantor}}, {{ui:Organist}}, {{ui:Music}} and {{ui:Attendance}}, then the buttons.

| In the row | Meaning |
| --- | --- |
| A label before the time, such as "Brass" | A badge for a special ensemble at this Mass. Administrators click it ({{ui:Change or remove the badge}}) or the "+" ({{ui:Add a badge (e.g. Brass)}}) to set one in the small "Badge" dialog, where {{ui:Save}} keeps it and {{ui:Remove}} takes it away. |
| Feast name with a color dot and a rank | The liturgical day. Inside a weekend block only a feast that differs from the Sunday is shown. |
| Colored choir labels under the feast | The choirs that sing. |
| "+ Name (Violin)" under the feast | Additional musicians booked for a wedding or funeral. |
| 🔒 and "No Music provided" | The parish is not responsible for the music; the row is shown for reference. |
| "School" in the cantor column | A school Mass: the students sing. |
| "NO REHEARSAL" | A canceled rehearsal. |
| 🚪 | A rehearsal at an unusual time or a concert whose room is not reserved. Click it to write the room request email to the office ({{ui:Click to request room reservation}}). |
| 🤖 | The service was imported from the parish calendar automatically. |
| Grayed out, "No longer in the parish calendar" | A funeral or baptism taken from the parish calendar is no longer there. Delete it if it was canceled; the mark goes away by itself when it is back in the calendar. |
| "Music Sent" in the music column | The music has been emailed. "Tentative" marks a service that may still be dropped. |
| 📅 and "no service scheduled" | A feast day of the liturgical calendar without a service (administrators, filter {{ui:All}}). |
| 📌 and a text such as "Office Closed" | A day info. Administrators edit it with the pencil ({{ui:Edit day info}}). |
| 🎂 "Birthday: " and a name | The birthday of an active member of a choir you lead (as director, assistant or accompanist), with the choir's name. Only month and day of the birthday in the person's account count. Someone born on 29 February shows on 28 February in other years. The same birthdays are in your calendar subscription. |
| 🗓, 🔁, 📍, 💰, 🎤, 🎼 | A meeting, a recurring meeting, an event, a payroll deadline, an audition or an outside concert; see [Meetings, events and day infos](#meetings-events-and-day-infos). |

When the list is empty it says "No services found."

## Assign the cantor and the organist

Administrators pick the cantor and the organist directly in the list. The list offers the active cantors and the active users with the Organist role; the music director is always among the organists.

- {{ui:⚠ Missing}} marks a service that still needs a person: Masses, funerals, weddings and quinceañeras. Other kinds show {{ui:– Select –}}.
- {{ui:— None —}} means that no one is needed. The service then no longer counts as missing.
- Cantors who are not available for this kind of service, according to the cantor availability on their account, are listed at the bottom under "Not available for this" with the reason, for example "evening masses only". They can still be chosen.
- At funerals and weddings the list is grouped by the answers to requests: "✓ Said yes", "⏳ Asked – waiting", "Other" and "✗ Declined". The 📞 button next to the list opens the requests; see [Ask cantors and organists for a funeral or wedding](/help/services/requests).

After a change the app confirms "Cantor assigned", "Cantor removed" or "No cantor needed" (and the same for the organist). If saving fails it says "Failed to assign. Reverting..." and puts the old person back. When a cantor is set or changed at a funeral and the automation "funeral cantor notification" is switched on under Settings, Automations, the chosen contact gets an email and the app says "Office notified".

A cantor who is signed in sees a 🔄 ({{ui:Find Substitute}}) next to their own name. It opens an email to all other cantors asking for a substitute.

## The music column

For service types that track whether the music was sent, administrators click the "–" ({{ui:Click to set Music sent}}) to mark the music as sent; the app answers "Status → Music sent". Clicking "Music Sent" ({{ui:Click to reset Music sent}}) takes it back ("Music sent reverted"). When you email the music from the service dialog, the status is set for the whole weekend by itself. For everyone else a click on the status opens the service. Masses that share the plan of a weekend's main Mass have no status of their own: they show "Music Sent" when the main Mass has it, and it is set and taken back at the main Mass.

## Open a service

- Without the Admin right, click anywhere in a row to open the service for looking.
- Administrators click the pencil ({{ui:Edit}}) at the right end of the row. For a weekend the pencil sits at the next Mass of the weekend that is not over yet, and it always opens the weekend's main Mass, which carries the plan for all Masses of that weekend (the same holds for Ash Wednesday and Christmas). A bar on the left of the dialog lists the Masses of the weekend.
- While a service dialog is open, ↑ and ↓ move to the previous or next service in the order of the list, across months.
- A service type without a dialog of its own answers "This service type has no detail window. Assign cantor and organist directly in the list."

What the dialog shows depends on the type of service; see [Add a service](/help/services/add) and the pages for [Mass](/help/services/mass), [funeral](/help/services/funeral), [wedding](/help/services/wedding) and the other types.

### Edit the feast name in the list

Administrators double-click the feast name ({{ui:Double-click to edit}}), type the new name and press Enter. Escape cancels. The app confirms "Feast updated".

## Add a service

{{ui:Add Service}} (administrators only) opens the "➕ Add New Service" dialog with the date preset to today or to the first day of the month on view. [Add a service](/help/services/add) describes the dialog. A new wedding, funeral or quinceañera opens its service dialog right after it was created.

The services of a whole month come from {{ui:Generate Plan}}; see [Generate the services of a month](/help/services/generate).

## Delete a service

Administrators click the trash can ({{ui:Delete}}) at the right end of the row and confirm "Delete this service?". The app answers "Service deleted". With the Admin limit "May not delete services" the trash can is missing.

## Meetings, events and day infos

Besides services, the list shows appointments of the music office. They also appear in the [calendar feed](/help/services/exports#the-calendar-feed) of the people who may see them.

- {{ui:🗓 Meeting}} ({{ui:Add a meeting}}) opens "🗓 Add Meeting". Fill in {{ui:Title}}, {{ui:Date}}, optionally {{ui:From (optional)}}, {{ui:Until (optional)}} and {{ui:Note}}, and choose under {{ui:Shared with}} who sees it: {{ui:Staff}}, a choir, or single people ({{ui:Add people — type a name…}}). Everyone with the Services right can add meetings; a meeting is seen only by its creator and the people it is shared with ("Only you and the people and groups selected here see this meeting — in Services and in their calendar feed."). Choose {{ui:Save}}; the app answers "Meeting saved".
- {{ui:📍 Event}} is the same dialog with {{ui:Event (staff away, can span days)}} selected: for a convention or trip, with {{ui:First day}}, {{ui:Last day (optional)}} and {{ui:Where / note}}. A multi-day event appears on each of its days as "Day 2 of 4".
- {{ui:📌 Day Info}} (administrators only) opens "📌 Add Day Info": a {{ui:Date}}, the {{ui:Banner text (e.g. "Office Closed")}} and a {{ui:Note (optional)}}. The text appears as a row in the list and as a label in the calendar view, on days with and without services. The app answers "Day info saved".

Only the creator can change or delete a meeting (pencil ✎ in its row; {{ui:Delete}} asks "Delete this meeting?" or "Delete this event?"). Recurring meetings (🔁) come from Settings, Recurring Services; there you change the series and who sees it. Deleting one of them removes only that date ("Only this date — the recurring meeting itself is managed in Settings → Recurring Services."). Payroll deadlines (💰) come from Timesheets, auditions (🎤, administrators only) from Auditions and outside concerts (🎼) from Concerts; ↗ ({{ui:Open in Auditions}}, {{ui:Open in Concerts}}) jumps there.

## The attendance column

The last column before the buttons is about who was or will be there. What it shows depends on your role:

- Choir members see {{ui:✋ Request Absence}} at the rehearsals and services of their choir. One click marks the absence ("✓ Absence"); another click takes it back. Section leaders ask with a reason and wait for approval.
- Administrators see a counter such as "0 absent", "2 pending · 1 absent" or "after Mass", and after a service with a paid ensemble or section leaders the button {{ui:Confirm}} until the attendance is confirmed ("✓ Confirmed"). At weddings and funerals {{ui:+ Musicians}} books additional musicians ({{ui:Add a second cantor or instrumentalists}}).

[Absences](/help/choirs/absences) explains requests, approval and the attendance check.

## Printouts, emails and downloads

The toolbar's {{ui:Email Schedule}}, {{ui:🖨 Overview PDF}} and {{ui:Download Schedule}} are described in [Printouts, downloads and the calendar feed](/help/services/exports). Emails with the music of a service start in the service dialog; see [Send the music to your musicians](/help/services/email-music).
