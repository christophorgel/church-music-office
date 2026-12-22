---
title: Generate the services of a month
summary: Generate Plan creates the month's services and rehearsals from the recurring services and the choirs' rehearsal days, with the readings and feast of each day from the liturgical calendar.
audience: [admin]
order: 58
related: [Services, Settings/servicetemplates, Settings/verse, Settings/servicetypes, Choir, Schoolservice]
---

{{ui:Generate Plan}} in the Services toolbar fills the month on view with services: every active recurring service that falls into the month, every School Mass and feast-day service, and the weekly rehearsals of the choirs. Each new service gets the feast, rank, color, lectionary cycle and readings of its day from the liturgical calendar, the choir that sings at that time, its warm-up, and the default organist of its template. Services that already exist at the same date and time are left alone, so you can run it again safely.

<!-- more -->

## Who may do this

Administrators only; the button is hidden for everyone else.

## Run it

1. In Services, open the month you want to fill.
2. Choose {{ui:Generate Plan}}. The button reads "Analyzing Ordo & Generating..." while it works.
3. The new services appear in the list at once and are saved one by one ("Saving services: 3/24..."). At the end the app says "Successfully created 24 services!" or, when everything was there already, "No new services to add for this month."

A service is never created twice: a template whose date and time already has a service in the plan is skipped. That is why the generator can be run again after you add or change a recurring service.

## What it creates

- **Weekly services** from each active recurring service of mode Weekly, on its weekday, within its season (year-round, the school year, Lent or Advent), with monthly rules such as "2nd of the month" and the Christmas break respected. A regular Mass is skipped on Holy Saturday, Stations of the Cross on Good Friday.
- **Date-specific services** on their fixed date or movable feast (Ash Wednesday, Good Friday, Easter Sunday, Thanksgiving …); a fixed date that falls on a weekend is skipped unless the template says otherwise or it is Christmas. The Immaculate Conception (December 8) on a weekday has a vigil Mass on December 7 at 5:30 PM and Masses at 6:30 AM, 9:00 AM, 12:30 PM and 5:30 PM, plus the School Mass at 10:30 AM. When December 8 is a Monday there is no vigil Mass; when it is a Saturday there is no vigil Mass and no additional Mass that day.
- **School Masses** from templates of the School Mass type, at most one per week when the "School Mass rule" is set; they start with the Gloria and Gospel Acclamation defaults from [General](/help/settings/general#music-defaults) and their feast reads "School Mass (…)" with the day's feast.
- **Rehearsals** for every choir with a weekly rehearsal day, within the choir's season, with the choir's rehearsal time and length, named "Church Choir Rehearsal" and so on; none in Holy Week.

For each service the generator also sets the template's notes, "with choir", livestream flag, standalone flag and default organist. See [Recurring Services](/help/settings/recurring-services) for the templates.

## Readings and feast

Unless the template says "Load liturgical data (Ordo)" is off, the generator looks the day up in the [liturgical calendar](/help/settings/liturgical-calendar), with the template's offset (a Saturday vigil uses the Sunday) or an Ordo override, and writes feast, rank, color, lectionary cycle and the four readings into the service. A "Default feast name" on the template replaces the calendar's name. Masses with readings get their AI overview written in the background afterward.

## Choirs and warm-up

A service "with choir" gets the choirs whose service day and time match it, honoring a choir that sings only in a certain week of the month and whether it sings in addition to or instead of the regular choir; if none matches, the main choirs are assigned. The first matching choir's warm-up time, or the template's, becomes the service's warm-up. The choirs' days, times and seasons are set in [Manage your choirs](/help/choirs/manage).

## Afterward

Check the month in the list: assign cantors, adjust single services, and delete what should not be there, as described in [Plan and look up the services](/help/services/plan). Changing a template later never changes services that exist; delete them and generate again, or edit them one by one.
