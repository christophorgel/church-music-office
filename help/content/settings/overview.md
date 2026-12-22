---
title: Find your way around Settings
summary: The Settings overview with its tiles, the search for a single setting, and the setup check.
audience: [admin]
order: 5
contexts: [Settings]
related: [Dashboard]
---

{{ui:Settings}} opens on the {{ui:Overview}}: one tile for every Settings page, grouped into {{ui:Organization}}, {{ui:Services}}, {{ui:Library}} and {{ui:Advanced}}, with a line of live status under each (how many users, templates, service types or layouts there are). {{ui:Search settings}} finds a page or a single setting by its words. The {{ui:Setup check}} on the right lists what still needs attention, with a button to the right page.

<!-- more -->

## Who sees it

Settings is in the sidebar of everyone with the Settings right and of every administrator. Changing things needs the Admin right; some pages have further rules of their own, which their pages in this manual explain.

## The navigation

Two rows of tabs sit above the content. The upper row has {{ui:Overview}} and the four groups; the lower row shows the pages of the group you are in:

| Group | Pages |
| --- | --- |
| Organization | [General](/help/settings/general), [Users](/help/settings/users), [Email Templates](/help/settings/email-templates), [Email Sending](/help/settings/email-sending), [Automations](/help/settings/automations), [Payroll & Timesheets](/help/settings/payroll), [Chart of Accounts](/help/settings/chart-of-accounts) |
| Services | [Service Types](/help/settings/service-types), [Recurring Services](/help/settings/recurring-services), [Liturgical Calendar](/help/settings/liturgical-calendar) |
| Library | [Archive Types](/help/settings/archive-types), [Hymnals](/help/settings/hymnals) |
| Advanced | [Modal Builder](/help/settings/modal-builder) |

Choosing a group opens the page of it you used last, or its first page. The app remembers the page you were on and opens it again the next time you come to Settings. Every page has its own address (`#/Settings/users`, for example), so you can bookmark it or send it to a colleague.

## The overview

Each tile names a page and says what it holds. Under the name, a status line shows the current state, for example "12 active users · 3 inactive", the name of the church, "8 templates", "5 active · 1 inactive" for recurring services, the number of feasts in the liturgical calendar, and for Automations "2 drafts to approve" or "Nothing to approve". Choose a tile to open its page.

## Search for a setting

Type into {{ui:Search settings}} (for example "organist", "PDF" or "wedding"). The tiles narrow down to the pages whose title, description or keywords match every word you typed. Below the search, {{ui:Matching settings}} lists the single settings that match, each with its label, its technical key and the page it belongs to; choose one to open that page. The list shows at most 25; "more — refine your search." tells you to narrow it down. If nothing matches, the overview says "No settings page or setting matches your search." Escape clears the box.

## The setup check

The card {{ui:Setup check}} looks at the data and lists findings, worst first. Its pill says "All good" or how many are "to fix". Each line is marked **Fix** (something that should be corrected), **Note** (information) or **OK**, and the first two carry a button ("Open Users", for example) that takes you to the page.

The checks are:

- Active users without an email address: "they get no schedules, reminders or password resets."
- Staff members without phone or email.
- Users whose end date has passed but who are still active.
- Service types not used in the last or next 12 months (a note).
- Recurring services that are switched off, "not generated in new plans" (a note).
- Whether any email templates are set up; without them "Emails to cantors and organists fall back to the built-in wording."

## The shared dialog

Most Settings pages edit their entries in the same dialog: a title, the fields, {{ui:Cancel}} and {{ui:Save}}. While saving, the button reads "Saving…". Escape, the × or {{ui:Cancel}} closes it without saving; clicking outside it does nothing. If saving fails, the app says "Could not save. Please try again." or the specific reason.
