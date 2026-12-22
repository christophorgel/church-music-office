---
title: Keep your to-do lists and meeting agendas
summary: Add tasks and meeting topics, give them due dates and attachments, hand them to a colleague as a print job, and tick them off when they are done.
audience: [staff, musician]
order: 10
contexts: [Todo]
related: [Dashboard, Choir, Services, Settings/users, Settings/general]
---

To-Do keeps the tasks of the music office as cards: meeting agendas on the left, task areas on the right. Type into the box at the bottom of a card and choose {{ui:Add}}. Click a task to change its text, or the pencil (✎) for a note, a due date, a list, a person and attachments. Tick a task when it is done; it is crossed out for a moment and then disappears. Tasks you assign to someone else appear in their "Assigned to me" card, and a print job sends a service folder, a file or a score to the person who prints it. Everything saves as you go.

<!-- more -->

## Who sees what

You need the To-Do right to see this area. It is part of the Office Admin role and of every administrator's rights; the music director sets it in {{ui:Settings}} under {{ui:Users}} (see [Who sees what](/help/getting-started/roles-and-access)). You do not need the Admin right to use To-Do: everyone works in their own lists.

You see three kinds of tasks:

- Your own lists and tasks. Nobody else sees them, unless they are assigned to someone or an administrator looks them up.
- Tasks other people assigned to you, in the card {{ui:Assigned to me}}.
- If the music director has set it up for your account, the tasks that others assign to a particular colleague, in a card "Tasks for …". This lets, for example, an assistant follow the office's tasks. There is no switch for this on screen.

Administrators may change or delete any task, but they also see only their own lists, what is assigned to them, and what they follow.

## The screen

The toolbar shows how many of your tasks are open ("12 open") and has these buttons:

| Button | What it does |
| --- | --- |
| {{ui:Sticky view}} | A compact layout for a small window at the side of the screen. The button then reads {{ui:Full view}}. The app remembers your choice. |
| {{ui:🖨 Print job}} | Creates a task with an attachment to print and hands it to a colleague. See [Print jobs](#print-jobs). |
| {{ui:PDF · full list}} | A PDF of all your open items. See [PDFs](#pdfs). |
| {{ui:+ List}} | A new task area. |
| {{ui:+ Meeting agenda}} | A new meeting agenda. |

Meeting agendas are in the left column. The right column holds, in this order: {{ui:Assigned to me}}, the "Tasks for …" cards, your task areas, and {{ui:General}} for tasks that belong to no list. When you have no meeting agendas yet, the left column says "No meeting agendas yet — “+ Meeting agenda”."

The line at the bottom reminds you: "Click an item to edit it · ✎ for note, due date and list · changes save automatically."

## Lists

### Task areas

1. Choose {{ui:+ List}}.
2. Enter a {{ui:Title}}. Pick a {{ui:Color}} (Default, Gold, Blue, Green or Purple) for the card's accent.
3. Under {{ui:Assign new items to}} you can name a colleague. Every task you add to this list is then assigned to them automatically. "– Nobody –" keeps the tasks with you.
4. Choose {{ui:Save}}.

The pencil (✎) in the card's title opens the same dialog ({{ui:Edit list}}). {{ui:Delete}} there asks "Delete “Title”?" and tells you how many items go with it ("Its 3 items are deleted too."). The {{ui:General}} card cannot be edited or deleted: it only appears while you have tasks without a list.

### Meeting agendas

A meeting agenda is a card with topic blocks, for example "Topics" and "Questions". It is meant for the standing meetings of the music office.

1. Choose {{ui:+ Meeting agenda}}. The title starts with "Meeting with " for you to complete.
2. Fill in {{ui:Title}} and, if you like, a {{ui:Subtitle}} (for example "Topics to raise, grouped by theme").
3. Under {{ui:Topic blocks (one per line)}} write one block per line. The first block is "Topics" by default.
4. Choose a {{ui:Color}} (meeting agendas start with Gold) and, if needed, {{ui:Assign new items to}}.
5. Choose {{ui:Save}}.

The card shows the first letter of the name as a tag, and the blocks in the order you wrote them. Each block has its own box to add a topic ("Add a topics topic…", "Add a question…" for a block named Questions). Topics whose block was removed later are listed under "Other".

Tick {{ui:Meeting held}} after the meeting; the card remembers it. The {{ui:PDF}} button prints the agenda with lines for notes, and the pencil (✎, {{ui:Edit agenda}}) opens the dialog again.

## Tasks

### Add and edit

Type into the box at the bottom of a card or block and press Enter or choose {{ui:Add}}. The text can be up to 255 characters. The cursor stays in the box so you can add the next task right away. If the task cannot be saved, the app says "Could not add" and leaves your text in the box.

Click the text of a task to change it in place. Enter saves, Escape cancels. Leaving the field saves too.

The pencil (✎) next to a task opens {{ui:Edit item}} with:

- {{ui:Text}} and a {{ui:Note}}. The note is shown in small print under the task.
- {{ui:Due date}}. The task then shows 📅 with the date. A due date in the past is marked in red while the task is open.
- {{ui:Assign to}}: a colleague, or "– Nobody –". See [Assign a task](#assign-a-task).
- {{ui:List}}: move the task to another task area, to {{ui:General}}, or into a block of a meeting agenda ("Meeting with Fr. X → Topics").
- {{ui:Attachments}} and {{ui:+ Add attachment / print job}}. See [Attachments](#attachments).

{{ui:Save}} needs a text ("Text required"). {{ui:Delete}} in the dialog asks "Delete this item?".

### Delete

The × at the right of a task turns into "Delete?" for two and a half seconds. Click it again to delete the task without any further question. Deleting a task also removes its attachments and uploaded files.

### Complete a task

Tick the box in front of a task. It stays crossed out for about four seconds, so you can untick it if you slipped, and then disappears for good: done tasks are deleted, not kept. The counter in the toolbar counts only open tasks.

A task someone else assigned to you is different: when you tick it, it disappears from your card, but the person who created it sees it crossed out with "✓ Done by Your Name" for seven days, so they know it happened. A task you assigned to someone else works the same way from your side: it stays in your list with "✓ Done by …" until the week is over, or until you delete it.

## Assign a task

In {{ui:Edit item}}, choose a colleague under {{ui:Assign to}}. The task stays in your list and shows 👤 with the name. For the colleague it appears in {{ui:Assigned to me}}, sorted by due date, with "from Your Name". A list can do this for you: set {{ui:Assign new items to}} in the list's dialog.

What the assignee can do: see the task and its attachments, open the attachments, and tick the task off. They cannot change the text, the note or the date and cannot delete it; those stay with the person who created the task (and with administrators). The server enforces this, not only the screen.

Open tasks assigned to you also appear on the Dashboard in a card {{ui:My tasks}} with their due dates and a button {{ui:Open To-Do}}.

If you follow a colleague's tasks ("Tasks for …"), you see what others assigned to them, with "from …" and, when they finish, "✓ Done". You cannot tick those off: "Ticked off by the assignee". Administrators may edit them.

## Attachments

A task can carry files, each with printing instructions. Open the pencil (✎) and unfold {{ui:+ Add attachment / print job}}. Under {{ui:Attach}} choose one of:

| Choice | What it attaches |
| --- | --- |
| {{ui:Service folder (generated)}} | The music folder the app generates for a service: pick the {{ui:Service}} (the next 60 days) and the {{ui:Folder}}: Choir folder, Organist folder, Cantor folder, One & Done folder or Full folder. A folder that does not exist yet is marked "(not generated yet)"; the attachment always opens the newest version once it exists. |
| {{ui:Upload a file}} | Your own file, up to 8 MB. |
| {{ui:Score from the archive}} | A file of a work in the Archive: type two or more letters under {{ui:Search the archive}}, pick the {{ui:Work}} and the {{ui:File}}. The octavo, then the piano or organ part, then the full score are listed first. |

Below that, set {{ui:Copies}} and tick {{ui:Double-sided}}, {{ui:Stapled}}, {{ui:Booklet}} or {{ui:Color}}. The attachment is added when you choose {{ui:Save}}.

Under the task, each attachment is a link (📁 folder, 📎 file, 🎼 score) with its printing instructions, for example "🖨 30× · double-sided · stapled". It opens in a new tab. A service folder that has not been generated yet says "not generated yet"; opening it then shows "This folder has not been generated yet. Please ask the music director." Attachments of a deleted service say "service deleted".

To change the instructions of an existing attachment, open the pencil (✎) and edit them under {{ui:Attachments}}; {{ui:Remove}} takes the attachment off. The × behind an attachment under the task does the same after a second click ("Remove?"). Only the person who created the task and administrators can add or remove attachments; the assignee can open them.

## Print jobs

{{ui:🖨 Print job}} in the toolbar creates a task and its attachment in one step and hands it to the person who prints.

1. Choose {{ui:🖨 Print job}}. The dialog {{ui:🖨 New print job}} opens.
2. Under {{ui:Assign to}} pick the person who prints, or "– Nobody (my task) –". The app remembers your last choice, and picks the {{ui:List}} that assigns to this person automatically if you have one. Only task areas and {{ui:General}} can be chosen here.
3. Choose what to print, as under [Attachments](#attachments), and the copies and finishing.
4. The {{ui:Task}} text is filled in for you ("Print Choir folder for Sun Oct 25, 10:15 · Feast – 30×", "Print filename.pdf", "Print Title of the work"). For a service folder the {{ui:Due date}} is set to the day before the service. Change both as you like.
5. Choose {{ui:Create}}.

The app confirms "Print job sent to Name" or "Print job added". Without a folder, file or score it says "Choose a service folder, a file or a score"; without a text, "Task text required".

## Tasks the app creates

Some tasks appear on their own. They have a dotted underline, and clicking them does something:

- 📋 "Fill in license info: 3 pieces (Oct 12 – Nov 1)". While pieces in the Masses of this week and the next two weeks lack license information, this task stands in the list of the person who keeps the licensing records, assigned by the music director. A click opens the list of those pieces so they can be filled in; when nothing is missing, the app says "All license information is complete." and ticks the task off. If you tick it off by hand, it stays done.
- 🪑 "Seating plan — rehearsal Wed, Oct 14" and "Seating plan — Mass Sun, Oct 18": one per rehearsal and Mass of the choir this week, in the music director's list "Weekly tasks". A click opens the seating chart of that date in Choirs (see [Seating chart](/help/choirs/seating-chart)). Once the plan for the date exists, the task is done, and the assistant gets 🪑 "Name cards — …" with "Click to open the seating plan and put the name cards on the seats as shown."
- "Print seating plan — Layout name", a print job with the plan as PDF attachment, created from the seating chart for the assistant.

These tasks are checked each time the To-Do area opens.

## PDFs

{{ui:PDF · full list}} saves "To-Do-YYYY-MM-DD.pdf" with the church's name, the title "To-Do", the date and the heading "Open items": your task areas, {{ui:General}} and then the meeting agendas, each with their open items and notes. Done items are left out.

The {{ui:PDF}} button of a meeting agenda saves the agenda alone, named after it, with its blocks and a "NOTES" section of ruled lines to write on during the meeting.

If the PDF library cannot be loaded, the app says "PDF library could not be loaded".

## Emails

To-Do sends no emails. The counter, the cards and the Dashboard card are the only reminders.
