---
title: Printouts, downloads and the calendar feed
summary: The cantor schedule and choir schedule as PDF, the Overview PDF of a date range, "Download All" for one service, and the personal calendar feed.
audience: [staff, musician]
order: 55
related: [Services, Dashboard, Choir, dialog:mass, Settings/general, Settings/emails]
---

From the Services toolbar you can download the {{ui:Cantor Schedule}} (who sings when, until the end of the planning period) and the {{ui:Choir Schedule}} (services by month, up to an end month you pick) as PDFs, email the cantor schedule to all cantors with {{ui:Email Schedule}}, and print all overview sheets of a date range in one file with {{ui:🖨 Overview PDF}}. Inside a service, {{ui:Download All}} gives you the overview sheet and the music of that service. Everyone has a personal calendar feed with the services they take part in; it is switched on from the Dashboard.

<!-- more -->

## Who sees what

The toolbar buttons appear for everyone with the Services right, except that staff accounts see neither {{ui:Download Schedule}} nor {{ui:🖨 Overview PDF}}. {{ui:Email Schedule}} needs an account that can send email (see [Email Sending](/help/settings/email-sending)). The Bulletin role sees {{ui:Download Bulletin}} in a service instead of {{ui:Download All}}.

## Download a schedule

1. Choose {{ui:Download Schedule}}. The window "📄 Download Schedule" asks "Which schedule would you like to download?"
2. Pick {{ui:Cantor Schedule}} ("who sings when, until the end of the availability planning") or {{ui:Choir Schedule}} ("services by month, you pick the end month next") and choose {{ui:Continue}}.
3. For the choir schedule, the window "🎵 Export Choir Schedule" asks {{ui:EXPORT UNTIL END OF:}} a month; choose {{ui:Generate PDF}}.

The cantor schedule runs from today to the end of the planning period set under [General](/help/settings/general#planning-period); the file is called "Cantor-Schedule-….pdf". The choir schedule lists the services with the choir month by month on US Letter, with the anthem for regular Masses, the rehearsals, a legend and the music director's contact; it is the same file [Manage your choirs](/help/choirs/manage) sends to a choir.

## Email the cantor schedule

{{ui:Email Schedule}} builds the cantor schedule PDF from today to the end of the planning period, attaches it and opens the email window addressed to every active cantor with an email address, with the subject and text of the template "Cantor Schedule" (see [Email Templates](/help/settings/email-templates)). Check the text and send it; see [Email the music and the schedule](/help/services/email-music). Without active cantors the app says "No active cantors found."

## The Overview PDF

{{ui:🖨 Overview PDF}} makes one PDF to print with all overview sheets of a date range, "the same as sheet 1 of “Download All”". Enter {{ui:From}} and {{ui:Until}}, tick the kinds of services to include, and choose {{ui:Create PDF}}. A weekend gets one sheet for all its Masses, with the main Mass as the standard and deviations in red. The sheets are sorted by date; the app reports "Overview PDF with 12 sheets downloaded" or "No services in this range."

## Download All for one service

In a service dialog, {{ui:Download All}} downloads a PDF with the overview sheet of the service (feast, schedule, cantors, music, notes) as page 1, followed by the scores chosen for it. For a weekend it covers all its Masses on one sheet. For the Bulletin role the same button reads {{ui:Download Bulletin}}: the overview sheet with the copyright list for the bulletin, and no choir scores. Hymn tunes come as usual; any other piece comes only with its Melody file, for example a piece the choir and the congregation sing together. See [Add a service and work in the service dialog](/help/services/add).

## The calendar feed

Everyone gets a personal calendar feed (an .ics address) with the appointments they take part in: services where they are cantor, organist or additional musician; the services and rehearsals of the choirs they sing in or lead; meetings shared with them; their to-dos; and, for administrators and the music director, the auditions. Choir members see the warm-up as its own entry, cantors a warm-up 30 minutes before the service. It is the same selection as {{ui:👤 Mine}} in Services.

Switch it on in the Dashboard with {{ui:Enable Calendar Sync}}, copy the address with {{ui:Copy}} and add it to your calendar app as a subscription; {{ui:Regenerate}} gives you a new address and makes the old one stop working. See [See your duties on the Dashboard](/help/getting-started/dashboard).
