---
title: Arrange the seating chart and plan a date
summary: Lay out seats and the piano, drag members onto them, make a plan for one Mass or rehearsal with absences and substitutes, and print or send it.
audience: [staff]
order: 30
related: [Choir, dialog:choir, Todo, Services, AbsencesChoir]
---

{{ui:Seating}} on a choir's page opens the seating chart. Drag a name from the list on the right onto the area and a seat is made where you drop it; switch on {{ui:Edit}} to place empty seats, move them, align rows or lay out a {{ui:Semicircle}} around the grand piano. You can keep several layouts. {{ui:+ Plan for date}} copies a layout for one Mass or rehearsal and marks who is absent; {{ui:Close gaps}} moves everyone together. {{ui:PDF}} downloads the chart, {{ui:Send to print}} hands it to the assistant's to-do list. Changes save by themselves.

<!-- more -->

## Open and close

Open the choir in Choirs and choose {{ui:Seating}}. The chart fills the page: the area with the seats, the list {{ui:Members}} on the right, and in the header the layout menu and the buttons. {{ui:Close}} returns to the choir page. Everything you change is saved about a second later; "Failed to save seating chart" means a save did not go through.

A new chart starts with one empty layout called "Default" and the hint "No seats yet".

## Seat the members

The list on the right shows the active members who have no seat yet, grouped by voice, with a star for section leaders. The header counts "Unassigned: 4 / 32".

- Drag a name onto an empty seat. Drag it onto a free spot and a seat is made there.
- Drag a seated name onto another seat to move the person; onto a taken seat to replace that person, who goes back to the list.
- A seat shows the first and last name, the voice part and a star for section leaders. A seat without a person says {{ui:Empty}}.
- Double-click a seat or a name in the list to open the person's member window.

## Edit the layout

{{ui:Edit}} switches edit mode on and off (Escape also leaves it). In edit mode:

- Click the area to place an empty seat. Drag seats to move them; they snap to a grid.
- Click a seat to select it, Shift-click to add more, or drag a rectangle around several. Command+A (Control+A) selects all. "3 selected" is shown in the toolbar.
- {{ui:Align}} puts the selected seats in one row with equal spacing ("Select at least 2 seats").
- {{ui:Delete}} in the toolbar, or the Delete key, removes the selected seats after "Delete 3 seats?".
- The cross on a seat takes the person off; on an empty seat it deletes the seat.
- The right mouse button opens a menu: {{ui:Add seat here}}, {{ui:Add grand piano here}}, {{ui:Add upright piano here}}, {{ui:Add organ here}}; on a seat {{ui:Remove member}} and {{ui:Delete seat}}.

### Grand piano, piano and organ

{{ui:+ Grand Piano}} adds the grand piano below the seats, or selects the one that is there. Instruments can be dragged at any time, not only in edit mode. Click one to select it, then move it with the arrow keys (Shift for bigger steps), rotate it with R (Shift+R the other way) or by dragging the handle above it, and remove it with the Delete key or the cross in edit mode. The right-click menu on an instrument offers rotating by 90 degrees, {{ui:Reset rotation}} and {{ui:Remove}}.

### Semicircle

{{ui:Semicircle}} asks "Seats per row, front to back (e.g. 8,10,12):" and places that many seats in curved rows around a grand piano, which it puts in the middle below the front row. If the layout has seats, it asks "Replace the 24 existing seats of …?" first. The rows are remembered for {{ui:Close gaps}}.

## Several layouts

The menu in the header lists your layouts, for example one for the church and one for the rehearsal room.

- {{ui:+ New}} asks for a name and creates an empty layout.
- {{ui:Rename}} renames the current one.
- {{ui:Delete}} deletes it after "Delete layout …?". The last layout cannot be deleted.

## A plan for one date

A plan is a copy of a layout for one Mass or rehearsal. It records who is absent and where the others sit that day; the layout it came from is not touched.

1. Choose {{ui:+ Plan for date}}. "Seating plan for one date" lists the choir's Masses and rehearsals of the next four weeks under {{ui:Mass or rehearsal}}; a date that already has a plan says "— plan exists".
2. Under {{ui:Based on}} pick the layout to copy. A rehearsal proposes a layout with "Rehearsal" in its name, a Mass one with "Church" or "Mass".
3. Choose {{ui:Create plan}} (or {{ui:Open plan}} if it exists).

Members with an approved or pending absence for that date are taken off their seats right away ("Plan created — 2 absent from the absence requests"). The plan appears in the layout menu under {{ui:Weekly plans}} and gets a bar with its name, "12 seated · 2 absent" and {{ui:Close gaps}}.

- The cross on a name marks the person {{ui:Absent this time}}; the seat is free for someone else. In the list on the right they appear under {{ui:Absent this time}}, marked "request" when the absence came from a request. The arrow puts them back on their seat, or into the list if the seat is taken. You can also drag an absent person onto a free seat if they come after all.
- {{ui:Close gaps}} moves the people of each row together towards the middle, in their order ("Moved together — 3 seat changes" or "No gaps to close").

"No upcoming Masses or rehearsals for this choir." means the choir is not assigned to a service in the next four weeks; "Set up a standard seating layout first." means no layout has seats yet.

### Substitutes for one date

In a plan the list on the right has {{ui:Substitutes this time}}: the additional musicians entered for that service. Type in {{ui:+ Add substitute…}} to search the substitute pool and click a name; the person is added to the service in Services as well ("… added to this service — drag onto a seat"). Their seat is marked "SUB". The cross next to a substitute asks "Remove … from this service? This also removes them in Services."

### The weekly to-do

Each week, the music director's to-do list "Weekly tasks" gets a task "Seating plan — …" for every Mass and rehearsal of the choir that week. Clicking it opens the seating chart and the plan for that date, or creates it. Once the plan exists the task is done, and the assistant gets the task "Name cards — …" to lay out the name cards as shown ("Name cards task added for …"). See [To-do lists](/help/planning/todo).

### Archive

A plan whose date has passed leaves the menu and goes to the {{ui:Archive}} button, which shows how many there are. Open one from the list "Archive" to see who sat where and who was absent; you can still change it. When you open the chart it starts on the standard layout you used last, never on an archived plan.

## Print and send

- {{ui:PDF}} downloads the current layout or plan as a landscape letter PDF in the choir's color, with the instruments drawn, names and voices on the seats and a star for section leaders. Absent people's seats are shown empty. "No seats to export" if the layout is empty.
- {{ui:Send to print}} makes the same PDF and creates the task "Print seating plan — …" with the PDF attached for the assistant ("Sent to print — … has it in the to-do list"). Sending the same layout again replaces the PDF on the still open task ("Print task updated"). It needs an assistant set up for print tasks ("No assistant configured").

## Who may do what

You need the Choir right to open the chart. Saving a layout works for everyone who can open it. Creating a plan, the to-do tasks and {{ui:Send to print}} need the Admin right ("Could not send to print: Not allowed").
