---
title: Prepare the music of a wedding
summary: The wedding dialog: prelude, processions, psalm, acclamations, Marian tribute and recessional from the pieces linked to weddings, the couple's email and payment, "Not responsible", and the PDFs for the musicians.
audience: [staff, musician]
order: 60
contexts: [dialog:wedding]
related: [Services, Archive, Settings/emails, Settings/general, dialog:service, dialog:funeral, dialog:mass]
---

A wedding opens in the "Wedding Service" layout: two columns of music fields under "Music Selection", then the {{ui:Notes}}, the couple's {{ui:Email (Couple)}} and the {{ui:Paid}} box. The music fields offer only pieces linked to weddings in the Archive; {{ui:Psalm}}, {{ui:Gloria}} and the acclamations come preset. {{ui:Email Couple}} writes to the addresses in the email field, {{ui:PDF for Musicians}} makes the PDFs and the email for the musicians. A wedding the parish does not provide music for is marked with {{ui:Not responsible}} and stays in the list. A new wedding opens this dialog right after it is created. General handling: [Add a service](/help/services/add).

<!-- more -->

## The fields

The wedding dialog of {{church}}:

{{list:dialog-fields:wedding}}

- {{ui:Prelude}}, {{ui:Procession}}, {{ui:Psalm}}, {{ui:Gospel Acclamation}}, {{ui:Offertory Hymn}}, {{ui:Communion Hymn}}, {{ui:Marian Tribute}} and {{ui:Recessional}} list only pieces that the Archive links to the occasion "Wedding" (see [Keep a piece](/help/archive/piece)). The lists are limited to the kinds of pieces that fit the moment, for example organ and piano pieces for the processions.
- {{ui:Psalm}}, {{ui:Gloria}}, {{ui:Holy}}, {{ui:Mystery of Faith}}, {{ui:Amen}} and {{ui:Lamb of God}} are preset with the parish's usual choices when the wedding is opened for the first time. Clear a field with × and it stays empty.
- {{ui:Marian Tribute}} offers {{ui:No presentation}} when the couple does not present flowers.
- No "last used" hints and no yellow checks are shown in a wedding.
- {{ui:Notes}} is the note of this wedding (names, readers, wishes); it is printed on the overview sheet.
- {{ui:Email (Couple)}} takes one or more addresses, separated by commas ("email1@example.com, email2@example.com"). {{ui:Email Couple}} uses them.
- {{ui:Paid}} records that the couple has paid the music fee.

Couples who use the parish's wedding music portal fill in their choices there; the portal creates the wedding in the Services tab and writes the chosen pieces into these fields, so you only check and complete them.

## Buttons

- {{ui:Email Couple}} (administrators): opens the email to the addresses in {{ui:Email (Couple)}}, with the text of the template "Wedding Initial Contact" from [Settings, Email Templates](/help/settings/email-templates). "No email address entered. Please fill in the Email field first." means the field is empty.
- {{ui:PDF for Musicians}} (administrators) makes the PDFs for cantor and organist and opens the email to them; {{ui:Generate PDFs}} makes them without an email. See [Send the music to your musicians](/help/services/email-music).
- {{ui:Download All}}: a ZIP with the overview sheet and the scores of the chosen pieces.
- 📎 ({{ui:Attachments / generated sheet music (downloads)}}): the generated PDFs of this wedding. A wedding has no attachments that return every year.
- {{ui:Not responsible}} ({{ui:Mark this service as "not responsible" (stays visible)}}): the parish does not provide the music for this wedding. The dialog shows the banner "🔒 Not responsible — No Music provided", the music fields and the download and email buttons are locked, and the list shows the wedding with 🔒 and "No Music provided". The app answers "Marked as \"not responsible\"."; the button then reads {{ui:Responsible again}} and takes the mark away ("Marking removed.").

Setting a choir piece in a wedding does not write it into choir rehearsals.

## People for the wedding

The cantor and the organist are chosen in the wedding's row in the Services tab, grouped by who has answered the request; the 📞 opens the requests and {{ui:+ Musicians}} books additional musicians such as a violinist. See [Ask cantors and organists for a funeral or wedding](/help/services/requests).

## Who may change a wedding

Administrators change everything. The assigned musicians see the wedding in their list and open it as "View Only" to look at the music and use {{ui:Download All}}. See [Add a service](/help/services/add#who-may-do-what).
