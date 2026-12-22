---
title: Review and send the automatic email drafts
summary: Settings → Automations: the daily check writes drafts (choir thank-you, rehearsal reminder, One-and-Done invitations) for you to approve; the payroll reminder and the funeral cantor notice go out by themselves once switched on.
audience: [admin]
order: 50
contexts: [Settings/automation]
related: [Settings, Settings/emails, Settings/mail, Choir, dialog:choir, dialog:mass, Timesheets, Settings/timesheets, dialog:funeral]
---

{{ui:Automations}} is where the app's automatic emails wait for you. A daily check creates drafts: a thank-you to the choir the day after a rehearsal (written by AI), a reminder two days before a rehearsal, and invitations 14 and 7 days before each service of the One & Done choir. You read, edit and send them with {{ui:Approve & send}}, or {{ui:Discard}} them. Nothing goes out by itself, with two exceptions you switch on here: the {{ui:Payroll reminder}} before each timesheet deadline and the funeral cantor notification.

<!-- more -->

## Who sees it

Administrators only; the server answers "admin only" to everyone else. The Settings overview shows how many drafts wait: "2 drafts to approve" or "Nothing to approve".

## The summary

Five cards at the top: {{ui:Open drafts}} and, each "On" or "Off", {{ui:Choir thank-you}}, {{ui:Rehearsal reminder}}, {{ui:One-and-Done}} and {{ui:Funeral notification}}.

## Email drafts

The list shows {{ui:Drafts}}, {{ui:Sent}} or {{ui:Dismissed}} emails. Each card names its kind (Choir thank-you, Rehearsal reminder, One-and-Done invitation), the milestone ("2 days before rehearsal", "14 days before", "7 days before", "1 day after rehearsal"), when it was created, the choir and the service, and how many recipients it has; open the recipients line to see their names. A One-and-Done invitation goes "To" the music director with the choir "in Bcc".

For an open draft you can:

1. Change {{ui:Subject}} and {{ui:Message}} in place. "Unsaved changes" appears on the card until you save.
2. {{ui:Save draft}} keeps your edits without sending.
3. {{ui:Regenerate}} (choir thank-you only) asks the AI for a new text; it replaces unsaved edits after "Regenerating writes a new AI text and replaces your unsaved changes."
4. {{ui:Discard}} removes the draft after "Discard this draft? It will not be sent."; it moves to the Dismissed list.
5. {{ui:Approve & send}} asks "Send this email now to 24 recipients?" and sends it with your current text. The card then says "Sent" with the time.

An invitation cannot be sent while no music director is chosen under [General](/help/settings/general#contacts): "Choose a Music Director in Settings → General before sending this invitation."

{{ui:Check for new drafts now}} runs the daily check at once ("This can take a minute (AI texts)."). It reports "Check complete — new: 1 thank-you, 0 reminder, 2 invitation" and switches to the Drafts list. Switching lists or running the check with unsaved edits asks first.

## Payroll reminder

Before each timesheet deadline, everyone paid by timesheet, plus always the Music Office Assistant (from General) and all section leaders, gets a friendly email worded by AI, different every time, with the pay period, the deadline and a link to their timesheet. The section shows whether "Automatic sending is ON" or "OFF — nothing is sent", the {{ui:Send}} list (1 to 6 days before), the {{ui:Next email}} with its date and facts, the recipients with their email, how they are paid and which link they get ("Personal link", "Sign-in link (admin)" or "No email — not sent"), and an example.

- {{ui:Turn on automatic sending}} asks you to confirm with the next date and the number of people; {{ui:Turn off}} stops it.
- {{ui:Preview email}} (later {{ui:New example (AI)}}) writes an example; {{ui:Send example to me}} sends it to your own address only.
- Warnings appear when Timesheets are not yet shown to employees ("Until then the personal links open an empty page.") or when the timesheets test mode sends every email to one test address. Both are set under [Payroll & Timesheets](/help/settings/payroll).

## Settings

- **Draft types.** Tick which drafts the check creates: {{ui:Choir thank-you email (1 day after rehearsal, AI-written)}}, {{ui:Rehearsal reminder (2 days before)}}, {{ui:One-and-Done invitations (14 and 7 days before each service the One & Done choir sings)}}.
- **AI writing style.** {{ui:Sender name used in the text}} and {{ui:Style examples}}: paste one to three of your typical emails to the choir; the more you add, the better the AI matches your tone.
- **Funeral — cantor notification.** When a cantor is assigned to, or changed for, a funeral, the chosen contact gets a short email right away. Tick {{ui:Notify a contact when a cantor is assigned or changed for a funeral}} and choose {{ui:Send to}}; the wording is the template "Funeral – Cantor Assigned / Changed" under [Email Templates](/help/settings/email-templates). Without a contact the app says "Please choose a contact for the funeral notification".

{{ui:Save settings}} saves all three groups.

## Where the texts come from

The thank-you, the payroll reminder and the regenerated texts are written by the AI from the choir's rehearsal and your style examples; see [What the AI assistant can and cannot do](/help/getting-started/ai-assistant). The One-and-Done invitations use the template "One & Done Choir" under [Email Templates](/help/settings/email-templates). All of them leave through the account set up under [Email Sending](/help/settings/email-sending).
