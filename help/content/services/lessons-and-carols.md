---
title: Plan Lessons and Carols
summary: The Lessons and Carols dialog: prelude, introit and processional hymn, up to nine lessons each with its passage, the text of the reading and the carol or anthem after it, the Vesper Responsory, closing hymn and postlude.
audience: [staff, musician]
order: 92
contexts: [dialog:lessons_carols]
related: [Services, Archive, Choir, dialog:service, dialog:vesper, dialog:concert]
---

A service of the type "Lessons and Carols" opens in its own "Lessons and Carols" layout, built like a Mass. On the left, {{ui:Music Selection}} holds all the music in two columns: {{ui:Prelude}}, {{ui:Introit}}, {{ui:Processional Hymn}}, the piece after each lesson ({{ui:After Lesson 1}} to {{ui:After Lesson 9}}), {{ui:The Vesper Responsory}}, {{ui:Closing Hymn}} and {{ui:Postlude}}. On the right, the column {{ui:Lessons}} holds the passage of each lesson and its text. {{ui:+ Add lesson}} adds the next lesson, up to nine. Below come the {{ui:Notes}}. General handling: [Add a service](/help/services/add).

<!-- more -->

## The fields

The Lessons and Carols dialog of {{church}}:

{{list:dialog-fields:lessons_carols}}

- {{ui:Lesson 1}} and the following fields name the passage, for example "Genesis 3:8-15". 📄 {{ui:Text}} next to it opens the text of the reading in a small window: paste it from the lectionary or the Bible you read from, so it is ready for the readers and the worship aid. {{ui:Done}} keeps the text, {{ui:Cancel}} or Esc drops the change; it is saved with the service. A ✓ on the button shows that the text is there.
- {{ui:After Lesson 1}} and the following fields offer choir pieces, hymns, ensemble and organ pieces: a choir anthem or a carol the congregation sings.
- ✎ {{ui:Note}} at {{ui:Prelude}}, {{ui:The Vesper Responsory}}, {{ui:Postlude}} and each {{ui:After Lesson}} field opens a small window for an explanation of the piece, for example a program note; it works like 📄 {{ui:Text}}. A ✓ shows that a note is there.
- The dialog shows the lessons up to the last one that holds something, at least the first. To drop a lesson, empty its fields.
- {{ui:Prelude}} and {{ui:Postlude}} also take a free text, as in a Mass.

## Choir, PDFs and downloads

{{ui:Choir(s)}} in the header (administrators) assigns the choir; its suggestions work as in a Mass. {{ui:PDF for Musicians}}, {{ui:Generate PDFs}} and {{ui:Download All}} put the pieces in the order of the service, lesson by lesson. See [Send the music to your musicians](/help/services/email-music).

## Who may change it

Administrators change everything; everyone else who sees the service opens it as "View Only". See [Add a service](/help/services/add#who-may-do-what).
