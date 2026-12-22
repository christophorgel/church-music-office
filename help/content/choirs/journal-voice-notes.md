---
title: Dictate rehearsal notes and let the assistant sort them by piece
summary: Speak your notes after a rehearsal into the choir journal, then let the assistant split them into one note per piece for you to check and save.
audience: [director, staff]
related: [Choir]
order: 30
---

After a rehearsal or a Mass you can speak your notes instead of typing them: the microphone button next to a note field turns your speech into text in the browser. Nothing is recorded or uploaded; only the words land in the field. {{ui:Assign to pieces}} then asks the assistant to split the general note into one note per piece, with the voice section and a "Rehearse again" mark where you said so. You check the list and choose {{ui:Save}} to add the notes. Nothing is saved before that.

<!-- more -->

## Open the journal

1. Open {{ui:Choirs}}, select the choir and click {{ui:Journal}}.
2. Click the rehearsal or the service. The page shows a "General" box and one box per piece of that rehearsal or service. How the journal itself works is in [Keep a journal of rehearsals and services](/help/choirs/journal).

## Dictate

1. Click the microphone button next to the note field. The first time, the browser asks to use the microphone; allow it for this site.
2. Speak. The words appear in the field as you go. The button pulses red while it listens.
3. Click the button again to stop. Clicking {{ui:Add}} or {{ui:Assign to pieces}} stops it too. You can correct the text by hand at any time.

The recognition runs in your browser in the language of your browser, and works in Chrome, Edge and Safari. Firefox has no speech recognition, so it shows no microphone button. The audio is not stored anywhere, not in the app and not on its server: only the text you see in the field exists.

If the browser blocked the microphone, the app says "The browser did not allow the microphone. Allow it for this site and try again."

## Let the assistant assign the note to the pieces

Speak or type everything that comes to mind into the "General" field: the pieces, the sections, what to repeat. Then:

1. Click {{ui:Assign to pieces}}. The button reads "Assigning…" while the assistant works.
2. A box "Suggested notes — check, change, then save" appears below the field, one row per note. Each row has the piece (or "General" when the remark is about the whole rehearsal), the voice section ("All", "Sopranos", …), the {{ui:Rehearse again}} mark and the text.
3. Change anything that is wrong: pick another piece, another voice, edit the text, or remove a row with the "×". The {{ui:Save}} button counts the rows, for example "Save 3 notes".
4. Click {{ui:Save}}. The notes are added to the journal, one entry per row, and the page refreshes. {{ui:Discard}} throws the suggestion away.

Your original text stays in the "General" field until you save, so nothing is lost if you discard the suggestion. The assistant only assigns a remark to a piece when it is clear which piece you meant; anything else stays a general note. A remark about one section becomes a note for that voice; praise is kept without the "Rehearse again" mark, and a request to work on something again gets it.

The button is only there when the rehearsal or service has pieces. When the note field is empty, the app asks you to "Dictate or type the note first, then assign it."

## What it costs

The assignment uses the AI assistant of the app. Each call appears under Settings → AI as "Choir Journal: Assign Notes to Pieces". A user whose account has the exception "no AI" gets "AI features are not enabled for your account" instead of a suggestion.
