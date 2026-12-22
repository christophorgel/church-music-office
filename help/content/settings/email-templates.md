---
title: Change the wording of the app's emails
summary: Settings → Email Templates: the built-in templates for music, schedule, substitute, room and funeral emails, their placeholders, a preview, test emails, custom templates and which trigger uses which template.
audience: [admin]
order: 30
contexts: [Settings/emails]
related: [Settings, Settings/mail, Settings/automation, Services, dialog:mass, dialog:funeral, dialog:wedding, Choir]
---

{{ui:Email Templates}} holds the wording of the emails the app prepares or sends: the music PDFs for cantors and organists, the cantor and choir schedules, the substitute request, the room reservation, the wedding couple's first email, the One & Done invitation and the funeral cantor notices. Choose a template on the left, edit {{ui:Subject}} and {{ui:Message}} on the right, insert placeholders such as `{serviceDate}` with a click, watch the {{ui:Preview}} with sample values, and {{ui:Save}}. {{ui:Send test to me}} mails the preview to your own address. {{ui:Trigger assignments}} decides which template each email uses.

<!-- more -->

## Who sees it

Everyone who can open Settings sees the templates; saving needs the Admin right (the server refuses the rest).

## The templates

The list on the left is grouped into {{ui:Service music}}, {{ui:Scheduling}}, {{ui:Notifications}} and {{ui:Custom}}; the filter row and the {{ui:Search}} box ("Name or text…") narrow it down. Pills mark a template as "Custom", "Customized" (its text differs from the built-in default) or "Not used" (no trigger uses it).

| Template | Used for |
| --- | --- |
| PDF for Cantor | The email with the music PDFs for the cantors of a service weekend |
| PDF for Cantor (Wedding/Funeral) | The same for the cantor of a wedding or funeral, with a personal greeting |
| PDF for Organist (Mass) | The automatic email to the organists of the weekend, sent after the cantor email, with a download link valid until the service |
| PDF for Organist | The music PDFs for the organist of a School Mass |
| Wedding Initial Contact | The first email to a wedding couple; it opens in the email window for review |
| One & Done Choir | The invitation to the chosen choirs for an open rehearsal and Mass |
| Substitute Request | The email to the other cantors when a cantor needs a substitute |
| Room Reservation | The email to the office to reserve the church |
| Cantor Schedule | The email to all cantors with the schedule PDF |
| Choir Schedule | The email to the members of a choir with its schedule PDF |
| Funeral – Cantor Assigned, Funeral – Cantor Changed | Sent automatically to the contact chosen under [Automations](/help/settings/automations) |

The editor's {{ui:Used by}} list names every place that sends the template, for example "Service window “Sunday Mass” → “PDF for Musicians” button" or "Services → “Email Schedule” to all cantors". A funeral template whose notification is switched off says "currently switched off".

## Edit a template

1. Choose the template in the list.
2. Change the {{ui:Subject}} and the {{ui:Message}}. The message editor offers {{ui:Bold}}, {{ui:Italic}} and a bulleted list; Enter starts a new line, and pasted text comes in as plain text.
3. Insert placeholders by clicking a chip under {{ui:Placeholders}}; it goes in at the cursor. Only the placeholders that the template's triggers fill in are offered. If the text still contains one that is not filled in for this email, a warning lists it: "Not filled in for this email: …".
4. Watch the {{ui:Preview}} on the right; it shows the subject and the message with sample values.
5. Choose {{ui:Save}} ("Template saved"). "Unsaved changes" is shown until you do; leaving for another template asks "This template has unsaved changes. Discard them?"

The subject cannot be empty ("The subject cannot be empty"). A built-in template that was never saved carries "Default text, not saved yet": until you save, the app uses its own built-in wording, and the button reads {{ui:Save default text}}. Once a template differs from the default, {{ui:Reset to default}} puts the built-in text back after you confirm.

Placeholders are written in curly braces, for example `{serviceDate}` (full date of the service), `{serviceTime}`, `{feast}` or `{feastName}`, `{greeting}` ("Dear Cantor(s)," or "Dear Organist(s)," chosen automatically), `{cantorFirstName}`, `{kantorSchedule}` and `{organistSchedule}` (the weekend's services with their cantors or organists), `{dateRange}`, `{choirName}`, `{userName}` (the signature name), `{officeName}`, `{cantorName}`, `{previousCantor}`, `{adminEmail}` and `{churchName}` (from [General](/help/settings/general)), and for the One & Done invitation `{date}`, `{pieces}`, `{warmUpTime}` and `{massTime}`. `{coupleName}` is not filled in automatically yet; replace it in the email window before sending.

## Send a test

{{ui:Send test to me}} sends the preview with sample values to your own account's address, after "Send this preview with sample values to your own address …?" Only you receive it; unsaved changes are included, and nothing is saved. The result is "Test email sent to …" or "Test email failed: …". Your account needs an email address and the app an account to send from (see [Email Sending](/help/settings/email-sending)).

## The One & Done recipients

The template "One & Done Choir" has a block {{ui:Recipient choirs}} with a checkbox per choir, saved immediately ("Recipient choirs saved"). These choirs receive the invitation when the One & Done button is used in a service window, and the drafts under Automations are addressed to them.

## Custom templates and trigger assignments

{{ui:New template}} creates a template of your own: give it a {{ui:Template name}}, a {{ui:Description (optional)}} and choose {{ui:Start from}} a blank template or a copy of an existing one. A custom template can use every placeholder, but the app only knows which ones will be filled in once a trigger uses it. {{ui:Delete}} removes a custom template that no trigger uses; otherwise the button says it is still used and to assign another template first.

{{ui:Trigger assignments}} lists every place that sends an email, from the service windows (cantor email, organist email, couple email) to the static ones (substitute request, room reservation, cantor schedule, choir schedule), each with the template it uses. Pick another template for a trigger and {{ui:Save}} ("Assignments saved"). The funeral notices and the One & Done drafts always use their own templates and are not on this list.
