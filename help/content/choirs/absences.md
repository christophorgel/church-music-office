---
title: Ask to be excused and approve absence requests
summary: The Absences area: the week-by-week cards of the choir's rehearsals and services, how a section leader asks to be excused, how an administrator marks people absent and approves or denies requests, and the emails that go out.
audience: [staff, musician]
order: 40
contexts: [AbsencesChoir]
related: [Choir, Services, Dashboard, Timesheets, Settings/users, mobile:absences]
---

Absences ("Choir Absence Planner") shows the upcoming rehearsals and services of the Church Choir, week by week, one card each. A card says where you stand: Present, Pending, Absent or Denied. Click a card to ask to be excused; the app asks for a reason and sends your request to the music director. Administrators pick a name first, mark people absent with one click, and approve or deny the requests listed under "Pending Absence Requests". You need the Absences Choir right to see this area; approving needs the Admin right.

<!-- more -->

## Who sees what

- You need the Absences Choir right to open the area. Of the access roles only Assistant comes with it; for anyone else the music director ticks {{ui:Absences Choir}} in the person's account under Settings, Users (see [Who sees what](/help/getting-started/roles-and-access)).
- Without the Admin right you see only your own cards, under "Absences for" and your name. You can ask to be excused, nothing more.
- With the Admin right you see the names of all active members of the Church Choir, the panel "Pending Absence Requests", and you can mark anyone absent at once.

The sidebar narrows by itself while Absences is open, to leave room for the cards.

## The cards

The cards run from today to the end of the choir season (Corpus Christi), grouped by week. A week starts on Saturday: "Week of Oct 17 - 23". Only services and rehearsals that the Church Choir is assigned to appear. When there is none, the page says "No events found in this date range."

Each card shows the kind of service at the top, the weekday, the date and the time, and at the bottom one of four words:

| Card | Color | Meaning |
| --- | --- | --- |
| Present | green | You are expected. |
| Pending | amber | You asked to be excused and nobody has decided yet. |
| Absent | red | Your absence is approved. |
| Denied | gray | Your request was turned down. |

## Ask to be excused

1. Click the Present card of the rehearsal or service.
2. In "Request Absence", answer "Please provide a reason for your absence:", for example a family event, vacation or illness (up to 200 characters). The app does not send a request without a reason: the field turns red.
3. Choose {{ui:Request}}, or press Enter. {{ui:Cancel}}, Escape or a click outside the box leaves everything as it was.

The card turns amber and says Pending, with the message "Absence requested". The music director receives an email "Absence Request: Your Name — Feast (Date)" with the service, date, time and your reason, and the line "Please log in to approve or deny this request."

You hear back by email as soon as an administrator decides: "Absence Request approved: Feast (Date)" or "Absence Request denied: Feast (Date)". The card then says Absent or Denied.

### What you cannot do yourself

- A click on an Absent card answers "Only an admin can remove approved absences". Ask the music director if you can come after all.
- A click on a Pending card is meant to take the request back, and a click on a Denied card to ask again with a new reason. At present the server allows both only for administrators, so the app answers "Error saving. Please try again." and the card keeps its state. Ask the music director to remove the request, or to approve it after all.

## For administrators

### Pick a name

Under "SELECT YOUR NAME" every active member of the Church Choir has a tile, sorted by last name ("No members found." if the choir has no active members). Click a tile to see that person's cards. {{ui:Back to names}} (with an arrow) returns to the tiles.

### Mark someone absent

With the Admin right there is no request and no reason: a click on a Present card marks the person absent right away (the card turns red and says Absent), and a click on an Absent card takes the absence back (Present). A click on a Pending card removes the request ("Request cancelled"); a click on a Denied card approves it after all (Absent). No email goes out when you mark someone absent or remove an absence; approving a denied card this way emails the person like any approval.

Approved absences count: the person is left off the service or rehearsal on the timesheets (see [Timesheets](/help/planning/timesheets)) and off the choir duties on their phone.

### Approve or deny requests

"Pending Absence Requests" appears at the top of the page as soon as a request is waiting; the badge counts them. Each row shows the person, the day and date, the time and the feast, the kind of service, and the reason in quotation marks. The rows are sorted by the date of the service.

- {{ui:Approve}} (with a check mark) approves the request ("Absence approved").
- {{ui:Deny}} (with a cross) turns it down ("Request denied").

The person gets an email "Absence Request approved: …" or "Absence Request denied: …" with the service, date and time, if their account has an email address. If something goes wrong, the app says "Failed to process request".

The same requests, with the same two buttons ({{ui:Approve}}, {{ui:Deny}}), are on the [Dashboard](/help/getting-started/dashboard#for-administrators) under "Absence Requests".

## The same thing from the Services area

Absences can also be handled in the Services area, in the Attendance column of a service or rehearsal that has the choir assigned:

- A section leader sees {{ui:✋ Request Absence}} on the services their choir sings at. It opens the "Attendance" window of that service with "Request absence for" their name: type the reason into {{ui:Reason for absence...}} and choose {{ui:Request}}. Without a reason the app says "Please provide a reason for your absence request". The window lists who else has reported an absence for this service, marked "Pending" or "Denied" where that applies, or says "Nobody has reported an absence."
- Administrators open the same window from the counter in that column ("2 pending", "1 absent", "0 absent" or {{ui:Confirm}}). Under "Section Leaders" every section leader of the service has a check box; a request waiting is tagged "Requested" with its reason, and the ✓ and ✗ next to it approve or deny it. Clearing a section leader's check box before the attendance is confirmed marks them absent (the message ends in "marked absent"); the × next to an approved absence removes it ("Absence removed"). The rest of the window, "Who was there?" and {{ui:Confirm attendance}}, is about paid singers and is described under [Timesheets](/help/planning/timesheets).

Choir members who are not section leaders do not ask: their {{ui:✋ Request Absence}} in Services marks the absence at once, without a reason or an approval.

## On a phone

Choir members and section leaders use the phone app for the same requests: see [Ask to be excused on your phone](/help/getting-started/phone-absences).
