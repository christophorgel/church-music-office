---
title: See your duties on the Dashboard
summary: What the Dashboard shows you, how to edit your profile and photo, how to subscribe to your duties in Google or Apple Calendar, and what administrators see in addition.
audience: [staff, musician]
order: 25
contexts: [Dashboard]
related: [Services, Choir, AbsencesChoir, Todo, Timesheets, Insights, Settings/users, mobile:dashboard]
---

The Dashboard is the first page after you sign in. It greets you by name and shows your upcoming duties: {{ui:Choir Duties}} for the services and rehearsals of your choirs, {{ui:Cantor Duties}} for the services where you are the cantor, each with the next five and {{ui:View all}} for the whole list. {{ui:Edit Profile}} changes your photo, birthday, phone, address, email settings and password. Under {{ui:Calendar Subscription}} you get a private link that shows your duties in Google Calendar, Apple Calendar or Outlook. Administrators also see the waiting absence requests, open journal notes and a few charts.

<!-- more -->

## What you see

At the top: "Hello, Your Name!" and "Overview of your upcoming duties", with {{ui:Edit Profile}} on the right. Below it your photo (or your initials), your name and email, and two numbers: {{ui:Choir Duties}} and {{ui:Cantor Duties}}.

Then two cards:

| Card | What it lists |
| --- | --- |
| {{ui:Choir Duties}} | The upcoming services and rehearsals of every choir you are an active member of, and services where you are entered as a substitute or additional musician (the title then ends in your role, for example "· Violin"). Rehearsals are tagged "Rehearsal" and titled "Choir Rehearsal" or "Section Leader Rehearsal". |
| {{ui:Cantor Duties}} | The upcoming services where you are the cantor. The title is the feast or, failing that, "Mass", "Funeral", "Wedding", "Concert" or "Service". |

Each line shows the title, the place, and the date and time. "Next 5 duties" are shown; {{ui:View all}} with the total opens the full list ("All Choir Duties", "All Cantor Assignments"); close it with {{ui:Done}}. When nothing is coming up, the card says "No upcoming items" and "You are all set."

Duties run from today to the end of the planning window the music director has set in Settings. Past services are never shown.

Which cards you get depends on your account:

- {{ui:Choir Duties}}: choir members, section leaders, organists, administrators, and anyone who has such a duty on the list.
- {{ui:Cantor Duties}}: cantors and administrators.
- The music director (the person set as music director in Settings) sees neither card. Both are replaced by the charts described below.

## Edit Profile

{{ui:Edit Profile}} opens the window "Edit Profile". It is the only place where you change your own data; everything else about your account is set by the music director under Settings, Users.

| Field | What to do |
| --- | --- |
| {{ui:Profile Photo}} | {{ui:Choose Image}} uploads a picture ("JPEG, PNG or WebP · max. 8 MB"). It is cut to a square and saved at once ("Profile photo updated"), without {{ui:Save}}. {{ui:Remove}} deletes it ("Profile photo removed") and your initials are shown again. A file that is not an image is refused: "Please choose an image (JPEG, PNG, WebP)."; a file over 8 MB: "Image too large (max. 8 MB)." |
| {{ui:Birthday}} | Type "MM/DD (year optional)". A wrong entry shows "✗ Use MM/DD or MM/DD/YYYY". The birthday appears in the Birthdays report of [Choirs](/help/choirs/manage#reports). |
| {{ui:Phone}} | Your number, formatted as a US number while you type. |
| {{ui:Address}} | Your postal address. |
| {{ui:Sending emails}} | Matters only if you write emails from the app (administrators). {{ui:Connect Google}} or {{ui:Use my Google account}} signs you in with Google so that your emails go out from your own account and land in its "Sent" folder; {{ui:Reconnect Google}} appears when that connection has expired. {{ui:Disconnect}} stops it after "Stop sending emails from your Google account? You can connect it again any time." "Not available yet." means the church has not set up Google sign-in. |
| {{ui:Email signature}} | The signature added to emails you write in the app. Paste it from Outlook, or type it; {{ui:Add image}} inserts a picture such as a logo. |
| "Current Password", {{ui:New Password}}, {{ui:Confirm Password}} | Leave them empty to keep your password; the current one is needed only when you change it. How to change it is in [Sign in and reset your password](/help/getting-started/sign-in#change-your-password). The form has a field Current Password as well, which you fill in only when you change the password. |

{{ui:Save}} saves the birthday, phone, address, signature and password together ("Profile saved"). {{ui:Cancel}} or × closes without saving them. If saving fails, the app says "Failed to save profile."; if only the signature could not be saved, "Profile saved, but the signature could not be saved: …".

Your name and email cannot be changed here. Ask the music director.

## Calendar Subscription

{{ui:Calendar Subscription}} puts your duties into the calendar on your phone or computer. Click the card's header to fold or unfold it.

1. Choose {{ui:Enable Calendar Sync}} under "Sync your service schedule to Google Calendar, Apple Calendar or Outlook." The app creates your private link ("Calendar sync enabled!").
2. Choose {{ui:Copy}} next to the link ("Copied!"). If the browser does not allow copying, the link is selected and the app says "Press Ctrl+C to copy".
3. Follow the steps under {{ui:Google Calendar}} or {{ui:Apple Calendar}} in the card: add a calendar "From URL" in Google Calendar, or "New Calendar Subscription..." in the Calendar app on a Mac, and paste the link. Outlook takes the same link as an internet calendar.

"Your calendar syncs automatically every 12-24 hours." Google can take up to a day before it first shows your events. Once your calendar app has fetched the link, the card shows the badge {{ui:Synced}} and starts folded.

The link is a password of its own: anyone who has it sees your duties. If it got into the wrong hands, choose {{ui:Regenerate link}}. The app asks "Regenerate Calendar Link": "This will invalidate your current calendar link. You will need to re-subscribe in your calendar app." Confirm with {{ui:Regenerate}} ("Calendar link regenerated!") and add the new link to your calendar.

### What the calendar contains

Only what concerns you, from 30 days back onward:

- Services where you are the cantor or organist, play as an additional musician, or where a choir sings that you belong to or lead, with that choir's rehearsals. The title ends in your part, for example "(Cantor)" or "(Church Choir)". The description names the cantor, the organist, the choirs and the service note. Cancelled rehearsals and services marked as not the music office's business are left out.
- A warm-up entry before each of these: your choir's warm-up time and place ("Warm Up"), or 30 minutes before the service for the cantor ("Warm Up (Cantor)").
- Your open to-dos with a due date, as all-day entries "TODO: …" (yours, assigned to you, or shared with you or your choir).
- Meetings and events that are yours or shared with you.
- For administrators and the music director: audition appointments.
- Concerts: everyone sees the concerts they take part in (their choir sings, or they are the cantor, organist or a musician), like any other service. Administrators and staff also see all other concerts, the rehearsals and set-up dates of outside groups, and the organ recitals, because the church is in use then.

## For administrators

Administrators see these cards above the duties, when there is something in them:

- "📨 Absence Requests": every request that is waiting, with the person, the service, the date and time, and the reason, or "No pending requests". {{ui:Approve}} and {{ui:Deny}} decide it ("Request approved", "Request denied") and the person is emailed. [Ask to be excused and approve absence requests](/help/choirs/absences) has the details.
- "📝 Choir journal": rehearsals and choir Masses of yesterday and today that have no note yet ("How did it go? Add notes while you still remember."). Click a line to write the note: [Keep a journal](/help/choirs/journal). Section leaders and people with the Choir right see this card too.
- Three charts at the bottom: "Services per Month", "Top 10 Repertoire (Academic Year)" and "Absences per Member (90 Days)". The music director sees them in place of the duty cards.

Everyone, not only administrators, gets "☑ My tasks" when someone has assigned an open to-do to them: the task and its due date, and {{ui:Open To-Do}} to go to [To-Do](/help/planning/todo).

The music director alone sees three more cards when they have content: "🎼 Concerts" ({{ui:Open Concerts}}), "💛 Patrons" ({{ui:Open Patrons}}) and "🎓 Scholars" ({{ui:Open Scholars}}), each with what is still open.

## Who sees the Dashboard

The Dashboard needs the Dashboard right. Every access role except Choir member comes with it, and it cannot be hidden from a sidebar. Choir members use the phone version instead, whose Dashboard is described in [Use the app on your phone](/help/getting-started/use-the-phone-app).
