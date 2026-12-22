---
title: Set up pay periods, payroll codes and timesheet rules
summary: Settings → Payroll & Timesheets: who sees timesheets, the pay period rhythm and deadlines, test mode, automatic emails, standard codes and times, budget booking, check request accounts, and the parish's payroll codes.
audience: [admin]
order: 60
contexts: [Settings/timesheets]
related: [Settings, Timesheets, CheckRequests, Budget, Settings/accounts, Settings/users, Settings/general, Settings/automation]
---

{{ui:Payroll & Timesheets}} holds the rules behind the Timesheets and Check Requests areas: whether employees see their timesheets at all, how pay periods run and when they are due, the {{ui:Test mode}} that sends every timesheet email to one address, the {{ui:Automatic emails}}, the standard payroll code per role, which choirs section leaders are paid for, the standard times of an event, how approved amounts are booked into the budget, the accounts for check requests, and the table of {{ui:Payroll codes}} with their rates. Who is paid how is set per person in Timesheets → People & payment.

<!-- more -->

## Who sees it

Administrators only. The page has two save buttons: {{ui:Save settings}} for everything above the codes table, and {{ui:Save codes}} for the codes.

## Access

{{ui:Show Timesheets to employees}}: off, only admins see the Timesheets tab; on, everyone with a timesheet payment method sees their own timesheet after their next login. See [Timesheets](/help/planning/timesheets).

## Pay periods

- {{ui:Rhythm}}: {{ui:Every 2 weeks (Sunday – Saturday)}} with a {{ui:First day of a pay period}} as the anchor, or {{ui:Twice a month (1st–15th, 16th–end)}}.
- {{ui:Timesheets due}}: a number of days before or after the period ends, and the {{ui:Due time (employees)}}.
- {{ui:Payroll deadline (you → payroll)}}: how many days after the period ends, and at what time, the payroll has to leave the office.
- {{ui:Payday}}: days after the period ends.
- {{ui:Accounting email (for “Send to accounting”)}}: where the payroll goes when you send it from Timesheets.

"Changes apply to pay periods that do not exist yet. Periods already opened keep their dates."

## Test mode

{{ui:Send all timesheet emails only to}}: while an address is set here, every email from Timesheets ("Send to accounting" and all notifications) goes only to this address, marked [TEST] with the real recipients in the text. Leave it empty to switch test mode off. The payroll reminder under [Automations](/help/settings/automations) warns while test mode is on.

## Automatic emails

All off by default; nothing is sent until you switch it on here, and push notifications follow the same switches:

- {{ui:Timesheet ready}}: email employees when their timesheet for a new pay period was filled in from the schedule.
- {{ui:Reminder before the deadline}}: email employees the day before the deadline if they have not signed yet.
- {{ui:Timesheet submitted}}: email you when an employee signs and submits a timesheet.
- {{ui:Approved or returned}}: email employees when you approve or return their timesheet.

## Standard payroll code per role

Used when timesheets are filled in from the schedule: one code each for section leaders (services and rehearsals), cantors, organists (services and rehearsals), funerals and weddings. The rate comes from the person; a different code for a single person is set in their [Payment tab](/help/settings/users#the-groups-and-payment-tabs).

## Section leaders

Tick the choirs whose rehearsals and services section leaders are paid for (services without a choir always count, except concerts: a concert counts only when "With choir" is ticked, so rentals and organ recitals never put section leaders on a timesheet). Leave all unchecked to count every choir. Choir directors are set per person in Timesheets → People & payment.

## Standard times

The start and end suggested on a timesheet line, as minutes before and after the event, for Masses and services, rehearsals, funerals and weddings. Rehearsals run from their start to their end time (set per choir under Choirs → Edit → Length, changeable per rehearsal in Services); the minutes here are added around that. The {{ui:Example}} column shows the result, for example "10:15 AM → 10:00 AM – 11:15 AM".

## Budget

When you approve a timesheet or check request, its amounts are booked into the budget; undoing the approval or returning the timesheet removes them again. Choose a budget subcategory for each kind of entry: section leader services and rehearsals, cantor, organist services and rehearsals, funerals, weddings, choir leadership (or {{ui:Category named like the choir}}), and entries added by hand (or {{ui:By the person's role (Section Leaders / Cantors / Organists)}}). {{ui:— not booked —}} leaves a kind out. See [Budget](/help/planning/budget).

## Check requests

The account and class code filled into the "Office use only" part of a check request, per kind of event and per role. Accounts come from the [Chart of Accounts](/help/settings/chart-of-accounts); an account that is no longer in the chart is marked "(not in the chart of accounts)". A group's own account (Choirs → Edit) comes first, then the payroll code's account, then this table. See [Check requests](/help/planning/check-requests).

## Payroll codes

The parish's payroll codes, for example 207921 Wedding or 207920 Section Leader. For each code: {{ui:Code #}} (leave it empty until the parish assigns one; the code is still usable and prints as "pending"), {{ui:Description}}, {{ui:Standard rate ($)}} and {{ui:Per}} event or hour, {{ui:Acct #}} and {{ui:Class code}} for check requests, {{ui:Only for}} one person or "everyone", and {{ui:In use}}. {{ui:+ Add code}} adds a row; {{ui:Save codes}} saves the table ("Codes saved."). A code that is no longer in use is unticked rather than deleted, so old timesheets keep their lines.
