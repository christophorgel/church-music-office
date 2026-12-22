---
title: Keep the library of warm-up exercises
summary: Collect the choir's warm-up exercises with instructions, a melody, files and a phase, so that the planner and the review deck can work with them.
audience: [staff, musician]
order: 50
contexts: [Warmups]
related: [Choir, Prayers, Settings/users]
---

{{ui:Warm-ups}} keeps the exercises your choir warms up with. Each exercise has a title, what it trains, how to do it, its range, difficulty and duration, a phase (from body and breath to the repertoire), and, if you like, a short melody or a notation file. The tab has three views: {{ui:Library}} is the collection, {{ui:Planner}} builds the warm-up for one rehearsal, {{ui:Review}} lets you check each exercise once. You see the tab with the Warm-ups right, and everyone who sees it can edit.

<!-- more -->

## Who sees and who edits

The tab appears for everyone whose account has the Warm-ups right. The music director sets it in {{ui:Settings}} under {{ui:Users}}; the checkbox is {{ui:Warm-ups}} in the Administration group, and the Assistant role includes it. Unlike most areas, there is no look-only mode here: whoever has the right can add, change and delete exercises and plans. The Admin right alone does not show the tab.

The place where a choir warms up is not kept here but with the choir itself, in the field {{ui:Warm-up location}} of [each choir](/help/choirs/manage).

## The three views

The row at the top switches between the views:

| View | What it is for |
| --- | --- |
| {{ui:Library}} | All exercises, grouped by phase. Add, edit and delete exercises here. This page describes it. |
| {{ui:Planner}} | A warm-up for one rehearsal or service: exercises in order, with a key and a note each, and a target time. See [Plan the warm-up for a rehearsal](/help/choirs/plan-a-warm-up). |
| {{ui:Review}} | A deck of cards, one per exercise, to look through the collection once. Only reviewed exercises are used by the planner's suggestion. See [Review the warm-up exercises](/help/choirs/review-warm-ups). |

## Find an exercise

The library groups the exercises by phase. Each group has a header with the phase number and name and the number of exercises in it; if some of them have not been reviewed, the header also says how many are "unchecked". Click a header to open or close the group. All groups start closed.

- Type in {{ui:Search exercises…}} to search title, purpose, tags and instructions. Matching groups open by themselves.
- The buttons next to the search field filter by phase: {{ui:All}} or one phase. With a phase chosen, its group is open.
- "No exercises found." means nothing matches.

An exercise card shows the title, the purpose, the duration, the difficulty (Easy, Medium or Hard), the range if one is set, its categories, the melody if one was entered, and chips for its notation files. An exercise that is switched off is marked "inactive"; one that has not been reviewed yet is marked "unchecked", a reviewed one carries a check mark.

Click a file chip to open the file: a MusicXML file opens in the practice player, a PDF or an image opens in a new browser tab.

## Add or edit an exercise

Choose {{ui:+ New exercise}}, or the pencil ({{ui:Edit}}) on a card. A dialog opens with these fields:

| Field | What to enter |
| --- | --- |
| {{ui:Title}} | The name of the exercise. Required. |
| {{ui:Purpose}} | What this exercise trains, in a few words. |
| {{ui:Instructions}} | How to do it. The review deck and the printed plan show this text. |
| {{ui:Range low}}, {{ui:Range high}} | The lowest and highest note, as text such as C4 and G5. |
| {{ui:Difficulty}} | {{ui:Easy}}, {{ui:Medium}} or {{ui:Hard}}. |
| {{ui:Duration (min)}} | Minutes the exercise takes, 0 to 30. The planner adds these up. An exercise with 0 minutes is never suggested. |
| {{ui:Phases / categories}} | Tick the phase or phases the exercise belongs to. The lowest ticked phase decides where the exercise is grouped and where the planner places it. |
| {{ui:Tags}} | Keywords, separated by commas. They are searched. |
| {{ui:Key pattern}} | How the exercise moves, for example "chromatic, semitone up". The review card shows it. |
| {{ui:Audio URL (optional)}} | A link to a recording or video. It appears as "▶ Video / audio" on the review card and in the planner. |
| {{ui:Active}} | Tick it to offer the exercise in the planner. An inactive exercise stays in the library but is not listed there. |

Below the fields is the melody editor ({{ui:Melody — enter notes}}, see below) and, once the exercise is saved, the section {{ui:Notation files}}.

Choose {{ui:Save}} to keep the exercise. The app says "Saved." and keeps the dialog open, now in edit mode, so that you can add files. Without a title it answers "Title is required." {{ui:Cancel}}, the × or the Escape key close the dialog without saving.

### Enter the melody

Instead of uploading a picture, you can enter the melody of an exercise on a treble staff. The result is drawn on the exercise card, on the review card, in the planner and on the printed plan.

1. Pick a note length in the small toolbar: {{ui:Half note}}, {{ui:Quarter note}} or {{ui:Eighth note}}. Quarter notes are preset.
2. Click on the staff at the pitch you want. Each click adds a note at the end of the melody. The staff reaches from B3 to E6; ledger lines are drawn as needed.
3. To move a note, drag it up or down, or click it and press the ↑ and ↓ keys.
4. To change a selected note's length, click another length button.
5. For a sharp or a flat, click the note and then {{ui:Sharp (select a note)}} or {{ui:Flat (select a note)}}. Clicking the same sign again takes it away. Without a selected note the hint reads "Select a note first, then ♯/♭".
6. Type a syllable into the small box under each note (up to 12 characters).
7. {{ui:Delete selected note}} or the Delete key removes the selected note; {{ui:Clear all}} empties the staff.

The melody is saved with {{ui:Save}} like the other fields.

### Attach notation files

The section {{ui:Notation files}} appears after the exercise has been saved once. If you try before, the app says "Save the exercise first."

1. Pick the kind of file: {{ui:MusicXML}} (.xml, .musicxml or .mxl), {{ui:PDF}} or {{ui:Image}} (.png, .jpg, .jpeg, .gif or .webp).
2. Choose the file and then {{ui:Upload}}. A file whose ending does not fit the kind is refused with "Invalid extension for type …". Without a file the app says "Choose a file."
3. The app answers "Uploaded." and lists the file. Click its chip to open it; the trash can ({{ui:Remove}}) deletes it after you confirm "Remove this file?" with {{ui:Confirm}}.

## Switch an exercise off or delete it

To keep an exercise out of the planner without losing it, clear {{ui:Active}} and save. The card is then shown as "inactive". The review deck has a {{ui:Deactivate}} button for the same thing.

{{ui:Delete}} at the bottom left of the dialog removes the exercise with its files, after you confirm "Delete this exercise and its files?" with {{ui:Delete}}. A plan that used the exercise keeps a line "Exercise #… (deleted)" that you can remove there.
