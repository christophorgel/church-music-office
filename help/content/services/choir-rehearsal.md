---
title: Plan a choir rehearsal
summary: The rehearsal dialog: start and end, cancelled or dress rehearsal, the warm-up, the service music folder, up to five pieces with their times, notes, and the printed plan.
audience: [staff, musician]
order: 40
contexts: [dialog:choir]
related: [Services, Choir, AbsencesChoir, Warmups, Archive, Settings/modalbuilder, dialog:service, dialog:mass, dialog:archive-choir]
---

A rehearsal opens in the "Choir Rehearsal" layout. At the top are {{ui:Start}}, {{ui:End}}, {{ui:Cancelled (No Rehearsal)}} and {{ui:Dress Rehearsal}}. "Music Selection" is the plan of the evening: the warm-up (the first ten minutes), {{ui:Piece 1 · Service music}} with the choir folder of the next Sunday the choir sings, then {{ui:Piece 2}} to {{ui:Piece 6}} from the Archive, each with a from–to time on the right. {{ui:Print plan}} prints the plan as a PDF, {{ui:Download All}} the scores. Pieces set in a Mass with a number of rehearsals are written into the rehearsals before it automatically. The choirs of the rehearsal are chosen in the header. General handling: [Add a service](/help/services/add).

<!-- more -->

## The fields

The rehearsal dialog of {{church}}:

{{list:dialog-fields:choir}}

### Start, end and status

- {{ui:Start}} and {{ui:End}} are the times of the rehearsal. A new rehearsal gets its end from the rehearsal length of its choir (see [Manage choirs](/help/choirs/manage)).
- {{ui:Cancelled (No Rehearsal)}} cancels the rehearsal: the list shows "NO REHEARSAL", and the music section of the dialog is hidden while the box is ticked. The pieces stay; untick to see them again.
- {{ui:Dress Rehearsal}} marks the rehearsal as the important one before a service. The name of the rehearsal in the list changes with it ("Church Choir Rehearsal" becomes "Church Choir Dress Rehearsal"), and the row is colored.

### The plan of the evening

The left column is what the choir sings, the right column when. Times are saved when you leave a field; a from–to pair that ends before it starts, or starts before the pair above it ends, is shown in red.

- The {{ui:Warm-up}} row is the first ten minutes from the start time and only shows them; it is not stored. Warm-ups themselves are planned in [Warm-ups](/help/choirs/warm-ups).
- {{ui:Piece 1 · Service music}} is the folder of a service: the choir PDF that {{ui:PDF for Musicians}} or {{ui:Generate PDFs}} made in that service's dialog. The list offers "Automatic — Sun 10/25 10:15 AM (next Sunday the choir sings)", the services of the coming two months as "Choir folder · …" ("(not generated yet)" when the PDF does not exist), and {{ui:— No service music —}}. The choice is saved at once; 📁 opens the folder, ⚠ means the folder is not generated yet ("not generated yet (Generate PDFs in that service)"). The same folder goes into {{ui:Download All}} and to the iPad app. "Service music could not be loaded." means the server did not answer.
- {{ui:Piece 2}} to {{ui:Piece 6}} are pieces from the Archive, mostly choir pieces; the fields search the whole Archive. Setting or removing a piece here changes only this rehearsal: the dialog does not ask about other rehearsals.
- {{ui:Notes}} at the bottom is the note of the rehearsal; it is printed on the plan.

### Pieces that arrive from a Mass

When an administrator sets a choir piece in a Mass or another service with a choir, the app writes it into the choir's upcoming rehearsals before that date, as many as the piece's "Rehearsals needed" in the Archive says, starting from the rehearsal nearest to the service. The piece lands in the first free piece field of each rehearsal. Taking the piece out of the service can take it out of the rehearsals again. This is described in [Add a service](/help/services/add#saving).

## Buttons

- {{ui:Choir(s)}} in the header: the choirs or ensembles of this rehearsal. Only their members see the rehearsal in their list and may request an absence for it.
- {{ui:Print plan}} ({{ui:Rehearsal plan as PDF}}) prints a one-page plan: date, choirs and time, "Opening prayer", "Warm-up" with its minutes, "Service music" with the folder's name, each piece with its time and composer, "Gospel of the coming Sunday: …" with the reading of the first Sunday after the rehearsal, and the notes. A cancelled or dress rehearsal is marked.
- {{ui:Download All}} downloads a ZIP with the overview sheet, the scores of the pieces and, at the end, the service music folder.

## Attendance and absences

Attendance is not part of the dialog. Choir members use {{ui:✋ Request Absence}} in the row of the rehearsal; administrators see the counter and confirm attendance there. See [Absences](/help/choirs/absences) and [Plan and look up the services of a month](/help/services/plan#the-attendance-column).

## Who may change a rehearsal

Administrators change everything. Choir members and section leaders see the rehearsals of their choirs and open them as "View Only"; they can look at the plan and use {{ui:Download All}}, but not change times, pieces or notes. Section leaders prepare their own rehearsal the same way through an administrator. See [Add a service](/help/services/add#who-may-do-what).
