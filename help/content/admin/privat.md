---
title: Record private income from weddings, funerals and recitals
summary: The Privat area: a private ledger of extra income by year, with totals, a breakdown by type and source, and a CSV export.
audience: [admin]
order: 10
contexts: [Privat]
related: [dialog:wedding, dialog:funeral, Timesheets, Budget]
---

{{ui:Privat}} ({{ui:Private Income}}) is a private ledger of the extra income a musician receives outside payroll: weddings, funerals, recitals, extra services. Each entry has a date, a type, a source (private, funeral home or church), an amount and a note. The area shows one year at a time with its {{ui:Total}}, the number of {{ui:Entries}}, the {{ui:Average per entry}} and the comparison with the previous year, a breakdown by type and by source, and the entries grouped by month. {{ui:Export CSV}} downloads the year.

<!-- more -->

## Who sees it

The area needs the Privat access right, which the music director grants under [Users](/help/settings/users). Everyone with the right can add, change and delete entries; the Admin right is not needed. The entries are not connected to payroll, timesheets or the budget.

## Choose a year

The {{ui:Year}} list offers every year that has entries, plus the current one; the arrows step back and forth. {{ui:Search}} narrows the table to entries whose type, source, note or date contains the text.

## The summary

Four cards: {{ui:Total}} of the year, {{ui:Entries}}, {{ui:Average per entry}} and "Compared to 2025": the difference to the previous year in dollars and percent, green when more, red when less ("No entries" when the previous year is empty). Below them, {{ui:By type}} and {{ui:By source}} list the shares of the year with a bar each.

## The table

Entries are grouped by month, with the month's sum in its heading, and show the weekday and date, {{ui:Type}}, {{ui:Source}}, {{ui:Note}} and {{ui:Amount}}. The footer repeats the total; when a search is active it adds "(3 of 12 entries)". Click a row, or its pencil, to edit it.

## Add or edit an entry

1. Choose {{ui:Add Entry}}, or click an entry.
2. Enter the {{ui:Date}} (MM/DD/YYYY) and the {{ui:Amount (USD)}}.
3. Choose the {{ui:Type}}: Wedding, Funeral, Recital, Extra Service or Other.
4. Choose the {{ui:Source}}: Private, Funeral Home or Church.
5. Add a {{ui:Note (optional)}}, for example the family name or the venue.
6. Choose {{ui:Save}} ("Entry added" or "Entry updated"). Enter in a field saves too.

A date that is not valid is refused ("Please enter a valid date (MM/DD/YYYY)."), and so is a negative amount ("Please enter an amount of $0.00 or more."). The table switches to the year of the saved entry.

{{ui:Delete}} in the form removes the entry after you confirm; the question names the type, date and amount.

## Export

{{ui:Export CSV}} downloads the entries of the selected year (filtered by the search, if any) as `private-income-2026.csv` with the columns Date, Type, Source, Amount and Note, and a total line at the end.
