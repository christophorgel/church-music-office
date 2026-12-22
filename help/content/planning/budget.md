---
title: Keep the budget on the parish's chart of accounts
summary: The Budget tab: categories and subcategories with their account, the requested, approved, spent and remaining amounts of a season, the items booked against them, unpaid items and the Financial Report.
audience: [admin, director]
order: 40
contexts: [Budget]
related: [Settings/accounts, Settings/timesheets, CheckRequests, Timesheets, Privat]
---

{{ui:Budget}} shows one season (July to June) of the music budget: the {{ui:Requested}}, {{ui:Approved}}, {{ui:Spent}} and {{ui:Remaining}} totals, and the categories as an accordion, each with its subcategories, their requested budget, what was spent and what remains. Every subcategory points to exactly one account of the parish's chart of accounts. Items are what was spent or received: entered here with {{ui:Add Item}}, or booked automatically when a timesheet or check request is approved. {{ui:Outstanding}} lists the unpaid items, {{ui:Financial Report}} sums the season with exports.

<!-- more -->

## Who sees it

The tab needs the Budget right or the Admin right. Both may add categories, subcategories and items; the server lets anyone with Budget or Admin write to the budget tables.

## The season

{{ui:Season (Jul–Jun)}} with its arrows chooses the academic year. The four totals and the accordion refer to it. Payroll lines that come from approved timesheets appear only once their month is over.

## Categories and subcategories

- {{ui:Category}} adds a main category ({{ui:Category name}}, for example "Orchestra, Scores…"). A category can be marked as excluded from the budget totals.
- {{ui:Subcategory}} adds a subcategory under a {{ui:Main category}}: {{ui:Subcategory name}}, the {{ui:Account (parish chart of accounts)}} it is booked to ("— no account yet —" until one is chosen; accounts come from [Chart of Accounts](/help/settings/chart-of-accounts)) and the {{ui:Requested budget ($)}}. The pencil on a subcategory edits it.
- A subcategory's row shows requested, approved, spent and remaining; click it to list its items.
- Deleting a category or subcategory deactivates it after a confirmation; subcategories that hold the payroll from the timesheets cannot be deleted ("… holds the payroll from Payments and cannot be deleted.").

The subcategories for payroll (section leaders, cantors, organists, funerals, weddings, choir leadership) are the ones chosen under [Payroll & Timesheets](/help/settings/payroll#budget); approving a timesheet or check request books its amounts there, and undoing the approval removes them.

## Items

1. Choose {{ui:Add Item}} (or {{ui:Add Item}} in a subcategory's list).
2. Pick the {{ui:Subcategory}}, enter the {{ui:Description}} ("sheet music, guest singer…"), the {{ui:Amount ($)}} and the {{ui:Date}}.
3. Tick {{ui:This is income (e.g. a donation)}} for a credit; amounts are always entered as positive numbers ("Amount must be greater than 0 — use “This is income” for credits.").
4. Set the {{ui:Payment status}}: {{ui:Not paid}} or {{ui:Paid}}. Add {{ui:Notes (optional)}} and choose {{ui:Save Item}} ("Item added").

In a subcategory's item list you can toggle the paid status with a click ("Marked as paid"), edit an item with the pencil or delete it with the trash can. Items that the app created from approved timesheets follow the service assignments and cannot be edited or deleted here ("Automatic payroll lines follow the service assignments in Payments …").

{{ui:Outstanding}} in the toolbar, with the number of unpaid items, opens the list "Outstanding / Unpaid" across all subcategories. A green pill with the number of volunteer services opens the services sung by unpaid volunteers.

## Financial Report

{{ui:Financial Report}} opens a report for {{ui:All time}}, {{ui:This season}}, {{ui:Last 12 months}} or a {{ui:Custom}} range ({{ui:From}}, {{ui:To}}): an {{ui:Overview}}, {{ui:Income — Collections & Donations}}, {{ui:By Category}} with approved, spent, utilization and remaining, a {{ui:Monthly Trend}}, {{ui:Outstanding / Unpaid}}, the payroll summed per person and month ("no individual line items") and the {{ui:Volunteer Coverage}}. {{ui:Export CSV}} and {{ui:Export PDF}} download it.
