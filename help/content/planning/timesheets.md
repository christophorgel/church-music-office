---
title: Fill in, sign and approve timesheets
summary: The Timesheets tab: your timesheet per pay period, filled from the schedule, signed and submitted; and, for the payroll admin, all timesheets and check requests of a period, approval, PDFs and sending to accounting.
audience: [staff, musician, admin]
order: 20
contexts: [Timesheets]
related: [CheckRequests, Settings/timesheets, Settings/users, Services, Budget, Settings/automation]
---

{{ui:Timesheets}} works by pay period: the arrows and {{ui:Current period}} move between periods. If you are paid by timesheet, you see {{ui:My timesheet}}: its entries come from the schedule (your services and rehearsals), you add what is missing, and you {{ui:Sign & submit}} it before the deadline. The payroll admin sees {{ui:All timesheets}} of the period, approves them with {{ui:Approve & sign}}, downloads the PDFs and sends everything to accounting with {{ui:Send to accounting}}, which closes the period. {{ui:People & payment}} sets how each person is paid. {{ui:My signature}} stores the signature you sign with.

<!-- more -->

## Who sees it

The tab appears for administrators and, once {{ui:Show Timesheets to employees}} is on under [Payroll & Timesheets](/help/settings/payroll), for everyone whose payment method is a timesheet (set per person under People & payment). The three views {{ui:All timesheets}}, {{ui:My timesheet}} and {{ui:People & payment}} are for the payroll admin, that is, an administrator without limits; employees see only their own timesheet. People paid by check request use [Check Requests](/help/planning/check-requests) instead.

## The pay period

The toolbar shows the period's dates and, under them, the deadlines; ‹ and › move to the previous or next period, {{ui:Current period}} returns to today's. The rhythm, deadlines and payday are set under Payroll & Timesheets.

## Your timesheet

1. Open the period. If no form exists yet, choose {{ui:Start my timesheet}}; the app fills it from the schedule with your services and rehearsals of the period, each with the standard start and end times, the payroll code and the rate that applies to you.
2. Check the lines: {{ui:Date}}, {{ui:Event}}, {{ui:Code}}, {{ui:Start}}, {{ui:End}}, {{ui:Hours}}, {{ui:Rate}}, {{ui:Note}}. Edit a line with ✎, remove one with ✕ (removed lines can be restored), or {{ui:+ Add entry}} for something the schedule did not know, for example "10:15 AM Mass" with a code and times. The summary table below adds the hours and amounts per code.
3. Choose {{ui:Sign & submit}}. The signature window offers {{ui:Use my saved signature}} or {{ui:Draw a new one}}; instead of drawing you can also use {{ui:Upload picture}} with a photo or scan of your signature (dark pen on white paper; the app removes the paper and crops it). Tick {{ui:Save as my signature for next time}} to keep it. {{ui:My signature}} offers the same upload. The app confirms "Timesheet signed and submitted."

While the period is open and the deadline has not passed, {{ui:Withdraw}} takes a submitted timesheet back so you can change it; you sign again afterward. A timesheet the admin returned shows the note with what to fix; correct it and submit again. {{ui:PDF}} downloads your timesheet as a PDF at any time. The statuses are "Waiting for employee", "Signed by employee", "Returned" and "Approved".

## My signature

{{ui:My signature}} in the toolbar opens your stored signature: draw a new one in the box ({{ui:Clear}} starts over), {{ui:Save signature}} keeps it, {{ui:Delete saved signature}} removes it. It is used when you sign a timesheet or, as an approver, approve one.

## All timesheets (payroll admin)

The overview lists every person who is paid in this period with payment method, form, number of entries, changes against the schedule, hours, amount and status; check requests appear in the same list. Click a row to open the form. In an open form, {{ui:‹ Previous}} and {{ui:Next ›}} (or the ← and → keys) move to the form before or after it in the list, and the count between them shows where you are ("3 of 12"); {{ui:‹ All timesheets}} returns to the list. The arrow keys are off while you edit an entry or a window is open. From the toolbar:

- {{ui:Create form}} starts a timesheet for someone who has none yet (pick the person in the list next to it).
- {{ui:Approve & sign}} approves every submitted form at once with your signature; the count is in the button. In a single form, {{ui:Approve & sign}} approves it, a draft can be approved without the employee's signature after a confirmation, {{ui:✉ Send link}} on a timesheet the employee has not signed yet offers a personal link that opens only that timesheet without a password, valid until the end of the pay period: by email, with {{ui:Copy link}}, or with {{ui:💬 Text}}, which opens the Messages app of your device with the person's number and a short reminder that contains the link (you send it there yourself; the button needs a phone number on file), {{ui:Return to employee}} sends it back with a note ("What needs to be fixed?"), and {{ui:Undo approval}} removes your approval. Approving books the amounts into the budget, as set under Payroll & Timesheets.
- {{ui:✉ Email people}} writes to the people of the list (choose by payment method or person), through the normal email window.
- {{ui:Download PDFs}} downloads the approved forms; forms that are not approved are left out and counted ("2 form(s) are not approved and are not included.").
- {{ui:Send to accounting}} opens the sending window with {{ui:To}} (the accounting address from Payroll & Timesheets), {{ui:Subject}} ("OLQA Payroll — pay period …"), a {{ui:Message}} that lists the forms, the weddings of the period and anomalies to check, and the PDFs as attachments. {{ui:Send & close period}} sends it and closes the period ("Sent to accounting. The pay period is closed."). In test mode the button reads {{ui:Send test email}} and the period stays open.
- {{ui:Close period}} closes a period by hand ("Nobody can change timesheets or check requests of this period anymore."); {{ui:Reopen period}} opens it again; if the forms were already sent, send the corrected ones again.

## People & payment (payroll admin)

The list shows everyone with {{ui:Payment method}}, {{ui:Employer}}, {{ui:Name for accounting}} and personal rates per payroll code; {{ui:Only people with a payment method}} hides the rest. Click a person to edit the same payment profile as the Payment tab under [Users](/help/settings/users#the-groups-and-payment-tabs): the payment method decides whether the person gets a timesheet, a check request or nothing ("volunteer").

## Reminders

The automatic emails around timesheets (timesheet ready, reminder before the deadline, submitted, approved or returned) and the payroll reminder before each deadline are switched on under [Payroll & Timesheets](/help/settings/payroll) and [Automations](/help/settings/automations). A personal link in those emails opens the timesheet directly.
