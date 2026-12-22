---
title: Plan the warm-up for a rehearsal
summary: Put together the warm-up for a rehearsal or service in the Planner, let the app suggest one, set a key and a note for each exercise, and print it.
audience: [staff, musician]
order: 51
related: [Warmups, Choir, Services]
---

The {{ui:Planner}} view of {{ui:Warm-ups}} holds one plan per rehearsal: a date, a target time, an optional link to a service or rehearsal, and the exercises in order, each with a key and a note. Add exercises from the library on the right, or let {{ui:Suggest}} fill the plan along the five phases. Every change is saved by itself. {{ui:Print}} opens the plan as a sheet with instructions and melodies. You need the Warm-ups right; everyone who has it can change plans.

<!-- more -->

## The screen

Open {{ui:Warm-ups}} and choose {{ui:Planner}}. The view has three columns:

- On the left, the list of plans, newest date first. Each entry shows the date, the title, the minutes planned against the target, the number of exercises and a link symbol when the plan is tied to a service. "No plans yet." appears before the first plan.
- In the middle, the plan you picked. "Create a plan on the left, or pick one." shows while none is chosen.
- On the right, the library of active exercises to add from.

## Create a plan

1. Choose {{ui:+ New plan}}. The app creates a plan called "Warm-up" for today with a target of 15 minutes and puts the cursor in its title.
2. Change the {{ui:Title}}, for example to "Thursday rehearsal".
3. Set the {{ui:Date}}.
4. Set {{ui:Target min}}, the minutes the warm-up should take, from 1 to 120.
5. Under {{ui:Service / rehearsal}} you can tie the plan to a service or rehearsal within a week before or after the date. {{ui:— not linked —}} leaves it free. When nothing is planned around that date, the list reads "No services around this date". Changing the date reloads the list and drops a link to a service that is no longer within the week.

The status next to the buttons tells you where you are: "Unsaved…" right after a change, "Saving…", then "Saved". If saving fails, it reads "Not saved" and the app says "Could not save the plan."

## Add exercises

The library on the right lists the active exercises by phase, with the phase symbol, the title, the duration, "recent" for an exercise used in one of the last three plans, and "unchecked" for one not yet [reviewed](/help/choirs/review-warm-ups).

- Type in {{ui:Search…}} to search titles, purposes and tags, or click a phase symbol to show one phase ({{ui:All}} shows every phase).
- Click an exercise to see its purpose, instructions, melody and video link in the preview below the list. With the list focused, ↑ and ↓ step through, Enter adds the previewed exercise.
- The ＋ ({{ui:Add to plan}}) on a row, or {{ui:Add to plan}} under the preview, puts the exercise into the plan. An exercise that is already in the plan can be added again ({{ui:Add again}}).

An added exercise is not simply appended. The planner places it in the order of a warm-up: phase 1 first, games next, then phases 2 to 5, after the last exercise of the same or an earlier place.

### Arrange the plan

Each line of the plan shows the phase symbol, the title, the duration, a {{ui:Key}} box (the key or the starting note) and a {{ui:Note}} box for a remark. Both are saved with the plan and appear on the printed sheet.

- Drag a line by its grip ({{ui:Drag to reorder}}) to move it.
- Click the title ({{ui:Show details}}) to open the purpose, instructions, melody and "▶ Video / audio" of that exercise under the line.
- The ✕ ({{ui:Remove}}) takes the exercise out of the plan.
- An exercise that was deleted from the library shows as "Exercise #… (deleted)"; remove the line.

The bar above the list shows the minutes per phase against the target. The number next to it turns red when the plan is longer than the target.

## Let the app suggest a plan

{{ui:Suggest}} fills the plan up to the target time with reviewed exercises along the phases: about 20 percent body and breath, 25 percent voice activation, 20 percent register and range, 20 percent intonation and ensemble, and the rest for the repertoire. Each of the first four phases gets at least one exercise; the fifth only when time is left. Exercises that appear in the last three plans come later in the draw, so the warm-up changes from week to week. Inside a phase the choice is random, so you get a different suggestion each time.

- Only exercises that are active, have a duration above 0 and were marked as reviewed in {{ui:Review}} are considered. Without any, the app says "No reviewed exercises yet — check them in “Review” first."
- If the plan already has exercises, the app asks "Replace the exercises in this plan with a suggestion?"; {{ui:Replace}} goes ahead.
- Tick {{ui:include a game}} to add one short exercise from a game category after the body and breath part. Its time comes off the target. The switch does nothing when the library has no exercise in such a category.

You can change, reorder and add to the suggestion afterwards like any other plan.

## Duplicate, print and delete

- {{ui:Duplicate}} copies the plan with its exercises, keys and notes to a new date: one week after the original, or today when that is already past. The copy is not tied to a service. The app says "Plan duplicated."
- {{ui:Print}} opens the plan in a new browser window and starts the print dialog. The sheet has the title, date, linked service, total minutes and number of exercises at the top, then each exercise numbered with its duration, phase and key, your note, its purpose, instructions and melody. From the print dialog you can also save it as a PDF. If the window does not open, the app says "Please allow pop-ups to print."
- {{ui:Delete}} removes the plan after you confirm "Delete “…” (date)?" with {{ui:Delete}}. The exercises stay in the library.
