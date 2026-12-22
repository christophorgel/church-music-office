---
title: Keep a psalm and the text of its verses
summary: Open a psalm setting in the Archive, edit it, and fill in its verses from the cantor or melody PDF.
audience: [staff]
contexts: [dialog:archive-psalm]
order: 20
---

A psalm in the Archive is one setting of a responsorial psalm: its title and composer, the lectionary cycle, its score files and the Sundays it belongs to. It also keeps the text of its verses, ready to copy wherever you need it. {{ui:Extract verses from}} fills that text in from the cantor or the melody PDF, so you do not have to type it.

<!-- more -->

## Open a psalm

In the Archive, search for the psalm by its title or composer and click its row. Psalms carry the category "Liturgy (Responsorial Psalm)". The psalm opens in a dialog, with its score on the right.

If you can edit the Archive, choose the pencil ({{ui:Edit}}) at the top to change anything. {{ui:Save}} keeps your changes. {{ui:Cancel}} leaves editing without saving them, but they stay in the form until you close the dialog. Close it and open the psalm again to see what is saved. The score files are under {{ui:Scores}} at the bottom of the dialog.

## Fill in the verses from a PDF

The app reads the attached PDF with AI and writes its verses into the {{ui:Verses}} field.

1. Make sure the psalm has its cantor sheet (file type Cantor) or its melody (file type Melody) under {{ui:Scores}}.
2. Choose the pencil ({{ui:Edit}}). When the psalm has no verses yet, the button is there without it.
3. In the list next to {{ui:Extract verses from}}, choose {{ui:Cantor PDF}} or {{ui:Melody PDF}}. Sometimes the melody sheet has the cleaner text.
4. Choose {{ui:Extract verses from}}. If the psalm already has verses, the app asks "Replace the current verses with the AI extraction from the Cantor PDF?" (or the Melody PDF). Choose {{ui:Replace}}.
5. Wait while the button reads "Analyzing Cantor PDF…". If you are editing, the PDF is shown under "Liturgical Year — Assigned Sundays", so you can compare the text with it.

The verses are saved right away. You do not need to choose {{ui:Save}} for them, and they stay even if you leave editing with {{ui:Cancel}}. Your other changes in the dialog are not saved with them.

### What the text looks like

- Each stanza is one paragraph, with an empty line between stanzas.
- The verse numbers are taken out. The AI is told to leave out the refrain and its label (R.) as well.
- Each stanza is one line of running text. A slash (/) marks every new measure: the AI puts one wherever the text passes a barline of the music, so every measure of a stanza is separated by " / ".
- Syllables split for the music (im - plore) are joined into whole words (implore).
- LORD and GOD, when the PDF writes them in capitals, come out in small capitals: Lᴏʀᴅ, Gᴏᴅ.
- The editor ends every stanza with ℟.

Check the text against the PDF. The AI copies the words, but it can misread a word, skip a line, or leave the refrain in.

### Possible typos

After the extraction, the app checks the spelling. If it finds something, a box "Possible typos" appears under the button, with one suggestion for each word. Click a suggestion to put it into the text. The change is saved at once.

### When it does not work

- "No Cantor PDF attached to this work. Upload one with file type "Cantor" first." The psalm has no file of the type you chose. Attach one, or choose the other PDF.
- "Save the work first, then extract." A new psalm has to be saved once before the app can read its files.
- "Verse extraction failed: …" The AI could not read the PDF, or it is not set up for this app ("AI is not set up"). The verses you had are left as they were. An administrator adds the AI key under Settings, General, in "AI (Claude)".

## Type the verses yourself

You can also type or paste the verses into the {{ui:Verses}} field while editing. Leave an empty line between stanzas. The editor ends each stanza with ℟. and colors any slash you type.
