---
title: Email the music and the schedule
summary: The email window of the app: the music PDFs for cantors, organists and choir from a service, the cantor schedule, substitute and room requests, and the ✉ button for any other email.
audience: [staff, admin]
order: 60
related: [Services, dialog:mass, dialog:schoolservice, Settings/emails, Settings/mail, Choir, Settings/users]
---

Most emails of the music office start in Services. In a service dialog, {{ui:PDF for Musicians}} builds the music packages (a cantor, a choir, an organist and, if there is one, a One and Done PDF with the overview sheet and the scores) and opens the email window addressed to the service's cantors, with the organists' package as a second email. {{ui:Email Organist}} and {{ui:Email Couple}} do the same for one role. In the toolbar, {{ui:Email Schedule}} sends the cantor schedule to all cantors. A cantor can ask colleagues for a substitute with 🔄, and a room request goes to the office with 🚪. The **✉** button at the bottom right opens an empty email window for anything else.

<!-- more -->

## Who may send

An email leaves from the account of the person who writes it: your own Google account when you signed in with Google and allowed sending, or the church's standard account when your account has {{ui:May send via the standard account}} under [Users](/help/settings/users). Without either, or with the limit {{ui:May not send emails}}, the app says "Sending emails is not enabled for your account." The church's account is set up under [Email Sending](/help/settings/email-sending); the wording of the emails comes from [Email Templates](/help/settings/email-templates).

## The email window

Every email opens the same window ("📧 Send Schedule" is its default title): {{ui:Subject}}, {{ui:To}} with {{ui:Cc}} and {{ui:Bcc}} to unfold, the {{ui:Message}} with {{ui:Bold}}, {{ui:Italic}}, {{ui:Underline}} and a list, attachments, and {{ui:🚀 Send email}}.

- Recipients are typed or picked: start typing a name, an email address, a choir or a group ("Section Leader", "Cantors", "School Mass" and so on); a group adds all its members at once ("Added 24 recipients", "3 skipped: invalid email address in the user profile"). An address that is already there is not added twice.
- {{ui:📎 Attach file}} adds files from your computer; {{ui:📚 From archive}} searches the music archive by title or composer and attaches scores, recordings or other files of a piece. There is a size limit for all attachments together.
- {{ui:🎵 Practice link}} inserts the placeholder `{PracticeTracks}`: every choir member who receives the email gets their own personal practice-page link in its place; see [Give your choir a practice page](/help/choirs/practice-page).
- Some emails offer a second email in the same window, for example "Also send the organist package" or "Also send the organist emails": tick it to send both at once.
- {{ui:🚀 Send email}} sends ("Email sent!"). A failure names the reason ("Failed: …").

## The music of a service

In a service dialog, {{ui:PDF for Musicians}} does several things in one go, with a progress bar ("Loading music data…", "Building overview sheet…", "Generating PDFs…", "Opening email…"):

1. It builds the overview sheet of the service (or the whole weekend) and merges it with the chosen scores into one PDF per role: Cantor.pdf, Choir.pdf (without the processional pieces), Organist.pdf, and "One and Done Choir.pdf" when the One & Done choir sings.
2. It opens the email window addressed to the assigned cantors, with the template "PDF for Cantor" (or "PDF for Cantor (Wedding/Funeral)"), the cantor package attached, and the organist email prepared as a second email with the template "PDF for Organist (Mass)".
3. After sending, the generated PDFs stay with the service, so the dialog and {{ui:Download All}} can offer them again. Missing files are reported ("Missing files: …").

{{ui:Email Organist}} sends only the organist's package, for a School Mass with the template "PDF for Organist". {{ui:Email Couple}} on a wedding opens the "Wedding Initial Contact" email for review. Which service type has which button is set per layout; see [Add a service and work in the service dialog](/help/services/add) and [Modal Builder](/help/settings/modal-builder).

## The cantor schedule

{{ui:Email Schedule}} in the Services toolbar attaches the cantor schedule PDF and addresses every active cantor with an email address, with the template "Cantor Schedule"; see [Printouts, downloads and the calendar feed](/help/services/exports). A choir's schedule is emailed from [Manage your choirs](/help/choirs/manage) with the template "Choir Schedule".

## Substitute and room requests

- A cantor who cannot sing a service they are assigned to clicks 🔄 ({{ui:Find Substitute}}) next to their name in the Services list. The email window opens with the template "Substitute Request" addressed to the other cantors.
- A rehearsal or concert whose room is not reserved shows 🚪 ("Click to request room reservation"). It opens the "Room Reservation" email to the office contact from [General](/help/settings/general#contacts).
- Asking a particular cantor or organist to take a funeral or wedding is a separate feature with its own Yes and No buttons; see [Ask cantors and organists whether they can take a service](/help/services/requests).

## Any other email

The **✉** button at the bottom right of every page opens the empty email window. It appears only for people whose account can send email.
