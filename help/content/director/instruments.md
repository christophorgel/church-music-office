---
title: Keep track of instruments and their maintenance
summary: Record the organ, pianos and other instruments of the parish, their tunings and repairs, the next due date, costs per fiscal year and the documents that belong to them.
audience: [director]
contexts: [Instruments]
related: [Concerts, Budget]
order: 30
---

{{ui:Instruments}} is the file of the parish's instruments: the organ, the pianos, a digital piano, a harpsichord. Each instrument keeps its details, its service history (tunings, maintenance, repairs), the documents that belong to it and the costs per fiscal year. The list shows when the next service is due: red when it is overdue, yellow when it is due within 30 days. Instruments that need attention come first.

<!-- more -->

## Add an instrument

1. Choose {{ui:+ Add instrument}}.
2. Enter at least the {{ui:Name}}. Choose the {{ui:Type}} and fill in {{ui:Location}}, {{ui:Maker}}, {{ui:Model}}, {{ui:Year built}} and {{ui:Serial number}} as far as you know them.
3. Set the {{ui:Service interval}} in months: pianos are usually tuned every 6 months, an organ is serviced once a year. The app uses it to compute the next due date from the last service.
4. Choose {{ui:Create instrument}}. The instrument window opens, where you add the service history and documents.

You can change every detail later in the instrument window. Choose {{ui:Save}} there to keep the changes.

## Record a service

Open the instrument from the list and choose {{ui:+ Add service}}.

- {{ui:Date}}: the day the technician was there, as MM/DD/YYYY.
- {{ui:What was done}}: tuning, maintenance, repair, inspection, cleaning or other.
- {{ui:Company / technician}} and {{ui:Contact}}: who did the work and how to reach them.
- {{ui:Cost}}: what it cost. The amounts add up per fiscal year.
- {{ui:Next due}}: the date the technician recommended. Leave it empty and the app takes the date of the service plus the instrument's service interval.
- {{ui:Description}}: what was found and done, and what to watch.

Choose {{ui:Add service}}. Click an entry in the service history to change or delete it.

## The next due date

The newest service entry decides: its {{ui:Next due}} date, or, when that is empty, its date plus the service interval. An instrument without a service entry or without an interval has no due date and shows "No schedule".

| Status | Meaning |
| --- | --- |
| Overdue | The due date is before today. Shown in red. |
| Due soon | The due date is within the next 30 days. Shown in yellow. |
| Up to date | The due date is further away. |
| No schedule | No service recorded, or no interval set. |

The list is sorted by this status, so what needs attention is at the top. The tiles above the list count the instruments that are overdue and due soon.

## Documents

In the instrument window, choose the kind of document (contract, invoice, report, manual, photo or other) and then {{ui:Upload}}. The app accepts PDF, Word, Excel and text files and images up to 20 MB. Click a document to open it; PDFs and images open in the browser, other files are downloaded. The arrow downloads a file, the cross removes it.

## Costs per fiscal year

The instrument window adds up the costs of all service entries per fiscal year, July to June, the same way the organ recital season is counted. The current year is marked. Costs appear only when a service entry has a cost.

## Inactive instruments

An instrument that is sold or taken out of use stays in the file: open it, take the check off {{ui:Active (in use)}} and choose {{ui:Save}}. It leaves the list and is found under {{ui:Inactive}}. {{ui:Delete}} removes an instrument only while it has no service history and no documents; otherwise it is set inactive instead.

## Who sees this

Only the music director: an administrator without any limits. Due dates are shown in this area only; they do not appear on the dashboard or in the calendar feed.
