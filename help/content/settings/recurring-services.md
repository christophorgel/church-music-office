---
title: Set up the recurring services, feast days and meetings
summary: Settings → Recurring Services: the weekly services and fixed feast days the plan generator creates, and the recurring meetings that go straight into Services.
audience: [admin]
order: 110
contexts: [Settings/servicetemplates]
related: [Settings, Services, Settings/servicetypes, Settings/verse, Settings/general, dialog:mass]
---

{{ui:Recurring Services}} holds the templates the plan generator works from: weekly services ("Saturday Vigil Mass, Saturdays 5:00 PM"), date-specific services for fixed or movable feasts ("12/25" or "ASH_WEDNESDAY"), and recurring meetings, which go straight into Services without the generator. Each template has an {{ui:Active}} switch; inactive ones are skipped. The table shows for each the mode, when and at what time it happens, its service type and the next date. See [Generate the plan](/help/services/generate) for how the templates become services.

<!-- more -->

## Who sees it

Everyone who can open Settings sees the list; adding, editing, switching and deleting need the Admin right ("Not allowed." otherwise).

## The list

The filter row shows {{ui:All}}, {{ui:Recurring}}, {{ui:Date-specific}}, {{ui:Meetings}} and {{ui:Inactive}} with counts; {{ui:Search}} looks in name, feast, date and type. The columns are {{ui:Active}} (a switch you can flip right here), {{ui:Name}} (with a "Choir" pill and its warm-up time, "Livestreamed", and the default feast), {{ui:Mode}} ("Weekly", "Date" or "Meeting"), {{ui:When}} (the weekday and season, the monthly rule, or the date), {{ui:Time}}, {{ui:Type}} and {{ui:Next}}, the next date the template produces ("—" for an inactive one, "None" when there is no upcoming date).

Flipping the switch says "Recurring service activated" or "deactivated"; for a meeting it also adds or removes the meetings in Services ("Recurring meeting activated · 12 meetings in Services").

## Add or edit a recurring service

1. Choose {{ui:Add Recurring Service}}, or the pencil on a row.
2. Enter the {{ui:Name *}} and leave {{ui:Status}} on Active.
3. Choose the {{ui:Mode *}}: {{ui:Weekly}} or {{ui:Date-specific}} ({{ui:Meeting (Services)}} is described below).
4. For a weekly service: {{ui:Day of week}}, {{ui:Season}} ({{ui:Year-round}}, the school year, {{ui:Lent}} or {{ui:Advent}}), and {{ui:Repeats}} ({{ui:Every week}}, {{ui:1st of the month}} to {{ui:4th of the month}}, or {{ui:Last of the month}}). Tick {{ui:Standalone Mass — not part of the weekend (e.g. French Mass on Saturday evening)}}, {{ui:School Mass rule (at most one School Mass per week)}} and {{ui:Skip the Christmas break (Dec 24 until Epiphany Sunday)}} as needed.
5. For a date-specific service: the {{ui:Date *}} as MM/DD (for example 12/25) or a movable feast: Ash Wednesday, Holy Wednesday, Holy Thursday, Good Friday, Holy Saturday, Easter Sunday, Thanksgiving or Annunciation, typed as `ASH_WEDNESDAY` and so on. {{ui:Ordo override}} uses the readings of another date (DD.MM.), {{ui:Ordo array index}} picks one of several sets, and {{ui:Skip fixed dates that fall on a weekend (except Christmas)}} does what it says; with it, a vigil (a template with an Ordo offset, such as 12/07 for 12/08) is also skipped when the feast day itself falls on a weekend.
6. Below, the {{ui:Time *}}, the {{ui:Service type}} (see [Service Types](/help/settings/service-types)), a {{ui:Default organist}} set on every service the template creates, the {{ui:Choir warm-up}} (empty means the choir's usual time), {{ui:With choir}}, {{ui:Load liturgical data (Ordo)}} with an {{ui:Ordo offset (days)}} (+1 for a Saturday vigil, which uses the Sunday readings), {{ui:Livestreamed}} (for reporting only), a {{ui:Default feast name}} that overrides the liturgical one, and {{ui:Notes}} for the created services.
7. Choose {{ui:Create}} or {{ui:Save}}.

While you edit, a line under the form shows the next three dates the template would produce ("Next dates: 10/24/2026 (Sat), …") or "No upcoming dates." A missing name or time is refused ("Name is required", "Enter a valid time"); a date code the app does not know says "Unknown date code. Use MM/DD (e.g. 12/25) or a keyword such as ASH_WEDNESDAY."

The generator skips Stations of the Cross on Good Friday and a regular Mass on Holy Saturday by itself. The school year months come from the church's settings.

## Recurring meetings

{{ui:Add Recurring Meeting}} opens the same form in meeting mode. A meeting has a {{ui:Repeats}} rule, a {{ui:Starting}} date (empty means from today), a {{ui:Day of week}} and {{ui:Season}}, a {{ui:Time *}} and {{ui:Until (optional)}}, and a list of people and groups the meeting is shared with: only the creator and the people and groups selected there see these meetings, in Services and in their calendar feed. Saving writes the meetings into Services at once ("Recurring meeting created · 12 new meetings in Services"); changing the rule rebuilds the upcoming ones. See [Plan and look up the services](/help/services/plan).

## Delete a template

The trash can asks "Delete the recurring service "…"?" Services already created from it stay in the plan; for a meeting, its upcoming meetings are removed from Services and past ones stay. To pause a template instead, switch it to inactive.
