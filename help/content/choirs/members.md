---
title: Add and manage choir members
summary: Add people to a choir, set their voice part and role, mark section leaders, pause or remove members, keep the substitute pool, and print name labels.
audience: [staff, musician]
order: 20
related: [Choir, Settings/users, AbsencesChoir]
---

On a choir's page in Choirs, {{ui:Add Member}} adds existing users, or creates a new person on the spot. Each member card shows the voice part (click it to change), a star for section leaders, and a role such as an instrument. The pause button moves a member to {{ui:Inactive Members}} and back; the cross removes them from the choir. A click on the card opens the full account window, the same form as under Settings, Users, with the person's voice and groups. Changing anything needs the Admin right; everyone else sees the same cards and window read-only.

<!-- more -->

## Add members

1. Open the choir and choose {{ui:Add Member}}.
2. In "Add Members", type in {{ui:Search...}} to narrow the list. Users who are already in this choir and substitutes are not offered.
3. Tick the people you want. The footer counts "3 selected" and the button reads "Add 3".
4. Choose {{ui:Add}}. The app confirms "3 members added".

### Create a new person while adding

If the search finds nobody, the dialog offers `Add "…" as a new member`. It opens "New Member" with the search text already in {{ui:First Name}} and {{ui:Last Name}} (or in {{ui:Email}} if you typed an address). Fill in {{ui:Phone}} and the {{ui:Voice}} if you know it and choose {{ui:Create & Add to Choir}}. The person is created as a choir member, added to this choir, and the app says "… created and added".

- An email address that another account already uses is refused.
- If someone with the same name exists, the app asks "Possible Duplicate" and lets you choose {{ui:Create Anyway}}.

A person created here has no password yet. The music director can send them a link to set one from their account (see [Users and access rights](/help/settings/users)).

## The member card

| On the card | Meaning |
| --- | --- |
| Voice badge | The voice part, or {{ui:Unassigned}}. Click it to pick a voice from the parish's list, or "-- None --". |
| {{ui:SL}} | The person is a section leader. |
| Role button | The role in this group, for example "Cantor" or "Oboe". {{ui:+ Role}} when empty. Click, type, press Enter or leave the field to save ("Role saved"); Escape cancels. |
| Star | Makes or unmakes a section leader. |
| Pause / play | Pauses an active member ("Member deactivated") or brings a paused one back ("Member activated"). |
| Cross | Removes the member from this choir after "Remove this member from the choir?". The account stays. |

Click anywhere else on the card to open the member window.

## Voice parts

The voice part belongs to the person, not to one choir: it is the same in every choir, in the seating chart, on name tags and in the choir list. Change it with the voice badge or in the member window under {{ui:Voice}}. The four sections on the choir page group the parish's voice parts by their first letter (S, A, T, B), so "S1" and "S2" both count as soprano.

## The member window

A click on a card opens the window for that person. It has the tabs {{ui:Person}}, {{ui:Roles}}, {{ui:Access}} and {{ui:Groups}}, and for administrators {{ui:Payment}}. It is the same form as in Settings, Users; see [Users and access rights](/help/settings/users) for the fields. Under {{ui:Groups}} ({{ui:Choirs & Groups}}) you tick the choirs and groups the person belongs to. The ticks are applied when you choose {{ui:Save}}: a group you untick keeps its record and moves the person to {{ui:Inactive Members}} there, so a later return does not create a second entry.

Without the Admin right the window is read-only and has no {{ui:Save}} button.

## Section leaders

The star on a card sets or clears the {{ui:Section Leader}} role of the person ("Section Leader assigned" or "Section Leader removed"). Being a section leader is a role of the account, so it shows in every choir.

A section leader is always a choir member: setting the role also sets {{ui:Choir Member}} and, when it is new, adds the person to the church choir.

## Roles and groups stay in step

Two groups in the Choirs list are tied to a role of the account: the group "Cantors" to the role {{ui:Cantor}}, the group "Section Leaders" to the role {{ui:Section Leader}}.

- Add someone to the group, and they get the role ("1 member added · role Cantor set"). Remove or pause them, and the role is cleared.
- Set the role (with the star, or in the member window under {{ui:Roles}}), and the person is added to the group ("Section Leader assigned · added to Section Leaders").
- When you save the member window and role and group disagree, the side you changed wins.

This matters for payroll: outside the choir season only services of groups the person is an active member of are paid.

## Active and inactive members

A paused member stays in the choir but is not counted, not on the seating chart, not on the PDFs, and not in {{ui:Quick Contact}}. Paused members still receive the choir schedule email and keep their practice page link. The day of pausing is kept for payroll. Open {{ui:Inactive Members}} at the bottom of the page and use the play button to bring someone back.

Deactivating an account altogether is done in the member window or under Settings, Users, not here.

## Substitutes

The {{ui:Substitute Pool}} in the name menu lists the substitute singers by voice. A substitute is a user with the role {{ui:Substitute}}; substitutes are not offered in {{ui:Add Member}}.

- {{ui:Add Substitute}} opens "New Substitute": {{ui:First Name}}, {{ui:Last Name}}, {{ui:Email}}, {{ui:Phone}}, {{ui:Voice}} (Soprano, Alto, Tenor or Bass), {{ui:Fee per Service}} and {{ui:Notes}}. {{ui:Save Substitute}} saves ("Substitute added").
- On a card: the voice badge changes the voice; the fee is shown as a badge; the envelope and phone icons are mail and call links; a note icon shows the notes on hover.
- {{ui:Not heard yet}} turns into {{ui:Heard}} with the date when you click it, once you have heard the person sing. Click again to undo.
- The pencil edits the substitute ("Edit Substitute"); the cross asks "Delete this substitute?" and deletes the account.

Substitutes are added to a particular Mass or rehearsal in the Services area or in the [seating chart](/help/choirs/seating-chart#substitutes-for-one-date).

## Print name labels

{{ui:Labels}} on the choir page prints the names of the active members, sorted by name, on a sheet of 30 labels (2 columns of 15, letter size), each name in bold with an arrow after it.

1. Choose {{ui:Labels}}. "Print Labels" shows the sheet with the names filled in and says how many names and sheets.
2. For a partially used sheet, pick {{ui:Start at position}}. More names than fit go onto further sheets; page through them with back and next.
3. Choose {{ui:Print}} and print on the label sheet. {{ui:Cancel}} closes without printing.

## Attendance

The Choirs area does not take attendance. Who was present at a service or rehearsal is recorded in the Services area; absences are handled under [Absences](/help/choirs/absences).
