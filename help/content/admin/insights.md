---
title: Read the reports on services, repertoire, licensing and AI use
summary: Insights: statistics on services, cantors and attendance for a period, which pieces the parish used, the weekly OneLicense report, and what the AI features cost.
audience: [admin]
order: 30
contexts: [Insights]
related: [Services, Archive, Settings/hymnals, Settings/servicetypes, Settings/general, Dashboard]
---

{{ui:Insights}} has four views: {{ui:Reports}} (services, rehearsals, cantor assignments, choir attendance and monthly activity), {{ui:Repertoire}} (how much of the library was used in the period and which pieces never were), {{ui:Licensing}} (the weekly report of pieces to report to OneLicense or CCLI) and {{ui:AI Usage}} (calls, tokens and estimated cost per AI feature, with a monthly budget). The period for the first two and the last is chosen at the top: {{ui:This season}}, {{ui:Last season}}, {{ui:Last 12 months}}, {{ui:All time}} or a {{ui:Custom range}}.

<!-- more -->

## Who sees it

Administrators only ("Not allowed" otherwise).

## Choose the period

The toolbar's buttons set the period; a season runs by the parish's academic year. {{ui:Custom range}} opens {{ui:From}} and {{ui:To}} fields (MM/DD/YYYY) with {{ui:Apply}}; a start after the end is refused ("The start date must be before the end date."). The label next to them says what is covered ("09/01/2026 – 08/31/2027", "Since …" or "All available data"). The Licensing view works by week and hides the period toolbar. The view and period are in the address, so you can bookmark them.

## Reports

Four figures: {{ui:Services}}, {{ui:Rehearsals}}, {{ui:Planned}} ("after today") and {{ui:Choir attendance}} in percent over past services. Below them:

- {{ui:Service Types}}: the services of the period by type, as bars, with the counts "With choir" and "Without choir".
- {{ui:Cantor Assignments}}: how many services have a cantor assigned, the average per cantor, how many upcoming ones are "Not yet assigned", and a bar per cantor.
- {{ui:Choir Attendance}}: by person and voice.
- {{ui:Monthly Activity}}: a chart of services with choir, services without choir and rehearsals per month.

## Repertoire

The figures {{ui:Works in library}}, {{ui:Used in period}} (with the share of the library), {{ui:Not used in period}} and {{ui:Never used}}, a {{ui:Field Coverage}} chart that shows which music slots of the services are filled, and the {{ui:Works}} list, switchable between {{ui:Most used}}, {{ui:Not used in period}} and {{ui:Never used}}. Click a title to open the piece in the Archive. A category list narrows everything to one archive category.

{{ui:Tracking settings}} decides what counts: tick the {{ui:Service types}} and the {{ui:Music fields}} whose entries are counted as "used" ({{ui:All}} and {{ui:None}} tick or clear a whole group), then {{ui:Save}}. At least one of each is required.

## Licensing

The {{ui:License report}} shows one week at a time (‹ and › move, {{ui:Last week}} jumps back) with its {{ui:Services}} and the {{ui:Pieces}} sung in them. The filter offers {{ui:To report (OneLicense and unknown)}}, {{ui:All pieces}} and {{ui:Unknown}}. For each piece you see its license source and number; {{ui:Edit}} lets you set them (and {{ui:Save}}), {{ui:Copy}} copies the number. Pieces entered as free text, not linked to the archive, are listed under {{ui:Entered as text}}: "Check these by hand." Each service has a livestream checkbox for reporting purposes.

When the week's pieces have been entered on OneLicense or CCLI, choose {{ui:Mark week as reported}}; the services then carry the date, and a link next to it clears the mark again. Only services of types that are included in license reports count (see [Service Types](/help/settings/service-types)); hymnals flagged under [Hymnals](/help/settings/hymnals) set the OneLicense source.

{{ui:Download a period}} exports every piece used between two dates as a CSV with license, song number, title, composer, copyright, reprint, stream and the dates used, for whoever enters the report.

## AI Usage

{{ui:AI Usage & Costs}} lists {{ui:Active areas}}, {{ui:Calls}}, {{ui:Tokens in / out}} and {{ui:Estimated cost}} for the period, the {{ui:Models}} used, a {{ui:Monthly trend}} chart per feature, and a table per area ({{ui:UI features}}, {{ui:Background and automation}}, {{ui:CLI and batch scripts}}, {{ui:Retired}}) with every AI feature of the app and its purpose.

The {{ui:Monthly budget}} card shows this month's cost against a limit you set and {{ui:Save}} ("Monthly budget saved."). It turns amber as the budget fills and says "Over budget" when it is passed; it is a marker and does not switch the AI off. The key and account behind the costs are set under [General](/help/settings/general#ai-claude); what the assistant does is in [What the AI assistant can and cannot do](/help/getting-started/ai-assistant).
