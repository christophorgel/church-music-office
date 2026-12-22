---
title: Keep liturgical music and Mass settings
summary: The Liturgy form of the Archive for Mass settings, acclamations, chant and other service music, with the Mass Part of a movement.
audience: [staff]
order: 33
contexts: [dialog:archive-liturgy]
related: [Archive, dialog:archive, dialog:archive-psalm, dialog:archive-alleluia, dialog:archive-dismissal, Services, dialog:mass]
---

The Liturgy form is the form of the "Liturgy" categories: Mass settings and their movements, acclamations, chant, and other music for the rite. It is deliberately short: title, composer, opus, key, difficulty and duration, plus {{ui:Mass Part}} for a movement that belongs to a Mass setting. Psalms, Alleluia verses and dismissal songs have forms of their own. Everything the form shares with the other archive dialogs is described in [Open and edit a piece of music](/help/archive/piece).

<!-- more -->

## What is on the form

{{list:dialog-fields:archive-liturgy}}

{{ui:Title}}, {{ui:Composer}} and {{ui:Opus / Catalog No.}} come first. Under {{ui:Music Details}} are {{ui:Key}}, {{ui:Difficulty}} and {{ui:Duration}}. A liturgical piece is complete with title and composer; language, voicing, key, difficulty, duration and rehearsals are optional, so the dialog adds {{ui:Language}} and {{ui:Voicing}} below the fields without requiring them.

The right column holds {{ui:External Links}}, {{ui:Recordings}} and {{ui:Status & License}}.

## Mass settings and their parts

A Mass setting is kept as a collection: the setting itself, and one piece per movement inside it. Open a movement and the form shows {{ui:Mass Part}}, a list of the parts of the Mass; the app proposes the part it reads from the title. The field is not shown for a piece that is not inside a collection. The collection is set up with the pieces editor, see [Import music](/help/archive/import). Which Mass setting a service uses is chosen in the service dialog; see [Plan a Mass](/help/services/mass).

## Chant

The chant categories under Liturgy (Gregorian chant, introit, gradual, offertory, communion, Gregorian Alleluia) follow their own rules: voicing, key, difficulty, duration and rehearsals are hidden, language is required, and a piece without a language is set to Latin.

## Files

The Liturgy form accepts Melody, Octavo, Other and Piano/Organ. The score preview beside the form shows the full score, the octavo or the cantor sheet, whichever exists first.
