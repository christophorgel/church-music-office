---
title: Plan the recital series and the concerts of outside groups
summary: Concerts: the parish's own organ recital series with organists, costs and budget, and the facility-use bookings of outside organizations with agreement, insurance, fees and checklist. Every concert is one service of the type Concert in Services.
audience: [director]
order: 10
contexts: [Concerts, Concerts/series, Concerts/rentals]
related: [dialog:concert, Services, Patrons, Instruments, Budget, Settings/mail]
aliases: [director/organ-recitals]
---

{{ui:Concerts}} has two tabs. {{ui:Our series}} plans the parish's own organ recital series: one season at a time, each recital with organist, date, status and the costs (fee, flight, hotel, other) against the season's budget, plus the pool of organists to invite. {{ui:Rentals}} keeps the concerts of outside organizations that use the church or parish hall: inquiry, dates, fees, the signed agreement and insurance, checklist and documents. Whatever the tab, a concert with a date is one service of the type Concert in Services: that service is what the calendar feed, the year plan and everyone's service list show. The module creates it with the concert and keeps its date, time and title current.

<!-- more -->

## Who sees it

Only the top administrator (an administrator without limits). Everyone else gets "Only the top administrator can manage organ recitals" or "Only the top administrator can manage concerts".

## One service per concert

A concert of either kind has exactly one service of the type Concert ([Plan a concert of the choir](/help/services/concert) describes that dialog). The module owns the date, time and title of that service: change them in the recital or the concert, and the service follows when you save. Music, choir and musicians are added to the service in Services, as for any other service. The service is the only calendar entry: the calendar feed and the Services list do not show the recital or the performance date a second time. Rehearsals and set-up dates of a rental are not services; they show as dates in Services and, for administrators and staff, in the calendar feed. In the calendar feed, only administrators and staff see concerts they take no part in; everyone else sees a concert only when their choir sings or they play or sing in it.

- When you create a recital or a concert with a date, the field {{ui:In Services}} offers {{ui:Create a new service}} on that day or, if a service of the type Concert already exists on that day, "Link to:" that service. A service that already belongs to another recital or rental is not offered.
- A recital or concert that is in Services shows "📅 In Services" with the day and time; one with a date but no service shows "Not in Services". Recitals and concerts from before October 18, 2026 start out that way: open each one once and link it, see [Link an existing concert](#link-an-existing-concert).
- {{ui:Unlink}} keeps the service in Services but ends the connection. A recital in Services cannot lose its date: "A recital that is in Services needs a date. Remove it from Services first."
- Deleting a recital or concert asks "Also delete the service?" when the service has no music, choir or musicians yet: {{ui:Delete service}} removes both, {{ui:Keep}} leaves the service in Services. A service with music stays in any case ("Its service stays in Services: it has music or musicians.").

## Our series

Choose the season in the toolbar list. The four tiles show the recitals of the season with how many are confirmed and how many in planning, the {{ui:Planned costs}} with the average per recital, the {{ui:Budget}} (click it to change; "Set budget" when none is set) and {{ui:Remaining}}, red when the costs exceed the budget. The list shows date, organist, status, fee, flight and hotel, with chips such as "✓ Flight", "Hotel open" or "📅 In Services". {{ui:Search organist, title, city…}}, {{ui:All statuses}} and {{ui:🗄 Archive}} narrow the list.

The tabs {{ui:Recitals}}, {{ui:Organist Pool}}, {{ui:Other churches}} and {{ui:Settings}} switch the view inside Our series.

### Add or edit a recital

1. Choose {{ui:+ New recital}}, or click a recital.
2. Pick the {{ui:Organist}} from the pool (or add one on the spot; "— open —" leaves it undecided), enter a {{ui:Title (optional)}}, the {{ui:Date}} and {{ui:Time}}, and the {{ui:Status}}.
3. Under {{ui:In Services}}, keep {{ui:Create a new service}} or link an existing concert service of that day. The service is named after the recital: "Organ Recital" or your title, followed by the organist.
4. Under {{ui:Costs}}: the {{ui:Fee (honorarium)}} and {{ui:Fee paid on}}, the {{ui:Flight}} with its route and a {{ui:Booked}} mark, the hotel ({{ui:Nights}}, {{ui:Rate / night}}, {{ui:Hotel}}, booked), and {{ui:Other costs}} with what they are. The sums and the {{ui:Total}} update as you type. Choosing an organist fills in the default fee and the domestic or international flight from Settings, as long as the fields are empty.
5. Add the {{ui:Program}} (pieces, one per line) and {{ui:Notes}}.
6. Choose {{ui:Create recital}} or {{ui:Save}}. A new recital with a date reports "Recital created and added to Services".

{{ui:🗄 Archive}} and {{ui:↩ Restore}} move a recital out of and back into the season; archiving does not touch its service. {{ui:Delete}} removes it "with all its costs" and asks about the service.

### Organist Pool

The pool lists organists with repertoire or specialty, agency, fee expectation, status and rating. {{ui:Add organist to the pool}} and the organist's form hold {{ui:First name}}, {{ui:Last name}}, {{ui:City}}, {{ui:Country}}, {{ui:Home airport}}, {{ui:Website}}, email and phone, {{ui:Agency / management}}, {{ui:Agent}} and {{ui:Agent email}}, {{ui:Fee expectation}} and {{ui:Fee note}}, {{ui:Repertoire / specialty}}, {{ui:Status}}, a {{ui:Rating}} of one to five stars and {{ui:Notes}}. {{ui:Add to pool}} or {{ui:Save}} stores it; a name is required ("Please enter a name.").

{{ui:🎹 Plan recital}} on an organist opens a new recital with them already chosen. An organist can be archived or removed from the pool.

### Other churches

A list of other churches that run an organ recital series of their own: to compare, to keep the dates apart and to find organists. The list shows the church with its city, the series with when it takes place, the organ, the contact and the website (the link opens the church's page). {{ui:Search church, city, series, organ…}} and {{ui:🗄 Archive}} narrow it.

{{ui:+ Add church}} or a click on a church opens its form with {{ui:Church}}, {{ui:City}}, {{ui:State / country}}, {{ui:Series name}}, {{ui:When}}, {{ui:Organ}}, {{ui:Website}}, {{ui:Contact}}, {{ui:Contact email}}, {{ui:Phone}} and {{ui:Notes}}. {{ui:Add church}} or {{ui:Save}} stores it; the church's name is required ("Please enter the church."). A church can be archived or removed from the list.

### Settings of the series

{{ui:Defaults for new recitals}}: the fee, the flight for a domestic and for an international organist (judged by the country), the number of {{ui:Hotel nights}} and the rate per night. {{ui:Budget per season}}: one amount per season. {{ui:Save settings}} stores both.

## Rentals

The tabs {{ui:Concerts}}, {{ui:Organizations}}, {{ui:Income}} and {{ui:Settings}} switch the view inside Rentals. In the Concerts view, tiles at the top show the upcoming concerts and three things to watch: "Awaiting signature", "Insurance missing" and "Fees outstanding"; clicking a tile filters the list. The toolbar has a filter row, {{ui:Search concert, organization, contact…}}, {{ui:All statuses}} and {{ui:🗄 Archive}}. The list shows date, concert, status, paperwork, fee and the checklist progress.

Statuses: Inquiry, Document sent, Signed, Confirmed, Done, Cancelled.

### Organizations

An organization has a name, a {{ui:Category (fee schedule)}} (Professional organization, Non-professional organization or Catholic Church affiliated, which decides its rates), contact name and title, email, phone, website, address, the date its insurance is valid until, and notes. {{ui:+ Organization}} adds one; in the list each shows its contact, "Insurance on file" and its concerts. An organization can be archived; deleting is "Only possible without concerts."

### A concert

1. Choose {{ui:+ New concert}}: pick the {{ui:Organization}} (or add one on the spot), enter the {{ui:Concert / event title}}, the {{ui:Facility}} (Church Sanctuary, Parish Hall, or both), the {{ui:Purpose (type of activity)}}, the {{ui:Performance date}} with its {{ui:Time}}, and under {{ui:In Services}} whether to {{ui:Create a new service}} or link one of that day. {{ui:Create concert}} creates the concert, its performance date and the service, named "title (organization)".
2. In the concert: the {{ui:Status}}, the dates (one or more {{ui:+ Performance}}, {{ui:+ Rehearsal}} or set-up dates, each with time and a note; the first performance is the service, and changing it changes the service), {{ui:Admission}} and the admission amount, the {{ui:Fee schedule}} (the organization's or another), equipment, personnel and publicity notes, the fee lines calculated from the dates and rates, which you can override line by line (↺ goes back to the calculated value) or extend with {{ui:+ Extra line}}, a {{ui:Special price}} if you agreed on one (see below), and the payment: {{ui:Invoiced}}, {{ui:Paid}}, {{ui:Amount received}}, {{ui:Check no.}}, {{ui:Expenses}}.
3. The checklist from the template, each item with a checkbox and a {{ui:Comment / who}}. Four items follow the concert's own dates automatically: document sent, document received, insurance received, fees paid.
4. Documents: {{ui:⬆ Signed agreement}}, {{ui:⬆ Insurance certificate}} and {{ui:⬆ Other}} upload files (PDF, image, Word or text). The log at the bottom records status changes, emails and the service ("Added to Services", "Linked to the service on …"); {{ui:Add a note (phone call, agreement…)}} adds your own.

Every field is saved as you change it. {{ui:🗄 Archive}} and {{ui:↩ Restore}} move a concert out of and back into the list; {{ui:Delete}} removes it with all dates, documents and notes ("Archiving keeps everything instead.") and asks about the service.

### Fees, staff attendant and special price

The fee lines come from the dates and the organization's {{ui:Fee schedule}}. The staff attendant is required on every performance day and costs a fixed $350 per performance day; rehearsals and set-up dates on other days need none. Its quantity and rate cannot be changed.

When you agreed on an individual price, enter it under {{ui:Special price}}. It replaces the calculated performance and rehearsal lines, which stay visible but crossed out, with the regular fee next to them for comparison. {{ui:Includes the staff attendant}} is ticked at first: the special price is then the whole fee. Untick it to add the staff attendant on top. Extra lines are always added on top. {{ui:Wording on the agreement (optional)}} replaces the sentence the Facilities Use Document prints for the special price. ✕ removes the special price, and the regular fees apply again.

On the Facilities Use Document a special price is printed as one line with the "Agreed price", followed by the staff attendant (if it is not included), the extra lines and the "Total Fee". The paragraph on fees for non-professional and Catholic groups, which names the regular minimum fee, is left out.

### Link an existing concert

A concert with a performance date but no service shows "Not in Services" above its dates, with {{ui:Link to service}}. It opens a small window: choose {{ui:Create a new service}} or an existing concert service on the performance day, then {{ui:Link}}. When you link an existing service, its day and time become the performance's. A recital without a service offers the same choice under {{ui:In Services}} when you open it; {{ui:Save}} links it.

### The Facilities Use Document

{{ui:📄 Document}} builds the policy and agreement as a PDF for this concert, with the organization, dates, fees and clauses from Settings. The standard clauses ask for payment no later than one week before the event and for the insurance certificate at least one month before. It ends with lines for the representative's signature, title, printed name and date, and a line for the parish to countersign. The COVID-19 waiver is off unless you switch it on in Settings. You can {{ui:⬇ Download}} it, {{ui:💾 Save to documents}} of the concert, or {{ui:✉ Email to organization}}. The concert checklist can be printed with its own button.

### Email the organization

{{ui:✉ Email}} opens a window with {{ui:To}} (the organization's contact), {{ui:Cc (optional)}}, a purpose (Facilities Use Document, Insurance reminder, Fees, Confirmation) that fills {{ui:Subject}} and {{ui:Message}}, and {{ui:Attach the Facilities Use Document (PDF) — this marks the document as sent}}. {{ui:Send}} sends it through the account set up under [Email Sending](/help/settings/email-sending) and notes it in the log.

### Income

The {{ui:Income}} view lists the concerts of one season (choose it in the list) with their fees, what was received and expenses, and the totals.

### Settings of the rentals

The {{ui:Settings}} view holds three templates, each with {{ui:Reset to default}} and its own save button:

- {{ui:Policy & agreement text}}: title, subtitle, the policy sections (add, reorder, remove), and the agreement with its introduction, the first clause for professional and for non-professional and Catholic groups, the line before the fee table, the numbered clauses, an optional COVID-19 waiver, the closing above the signatures and a note on fees.
- {{ui:Fee schedule}}: the rates per category for a performance and a rehearsal on another day, with the date they are effective since. The staff attendant is shown with its fixed rate per performance day and cannot be changed here.
- {{ui:Checklist template}}: the groups and items of the checklist every new concert gets; items marked "auto" follow the concert's dates and cannot be removed.

## Patrons

The patrons who fund the series are kept under [Patrons](/help/director/patrons).
