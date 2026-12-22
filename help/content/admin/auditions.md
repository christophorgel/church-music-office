---
title: Run auditions for section leaders and choir members
summary: Auditions: applicants with their CVs read by AI, statuses from New to Hired or Joined, emails, audition days with booking links, the audition booklet and the voice check report.
audience: [admin]
order: 40
contexts: [Auditions]
related: [Choir, Settings/users, Services, Settings/mail]
---

{{ui:Auditions}} keeps the applications for two areas: {{ui:Section Leader Auditions}} (paid positions, with a CV) and {{ui:Choir Auditions}} (new choir members). Upload CVs and the AI reads name, contact details and experience; or add a person by hand. Each applicant has a status, a rating, notes and an email history; {{ui:✉ Contact}} writes to them with the AI's help. An audition day gives every applicant a personal booking link and a page with the program; the {{ui:📘 Booklet}} prints schedule, evaluation sheets, CVs and music in one PDF. A choir applicant who passes is added to the choir with {{ui:➜ Add to choir}}.

<!-- more -->

## Who sees it

Administrators only; the server answers "Admins only" to everyone else.

## The two areas

The tabs at the top switch between {{ui:Section Leader Auditions}} and {{ui:Choir Auditions}}, each with its count. The statuses differ: for section leaders New, Contacted, Audition, Offer, Hired and Declined; for choir applicants New, Contacted, Voice check, Invited, Joined and Declined. The filter row shows them with counts; {{ui:🗄 Archive}} switches to the archived applicants and back ("← Back to active"). {{ui:Search name, email, city…}} and {{ui:All voice parts}} narrow the list.

## Add applicants

- **Upload CVs** (section leaders): choose {{ui:⬆ Upload CVs}} or drop files onto "Drop CVs here (PDF, Word, text or photo) — the AI reads name, contact details and experience." Files up to 8 MB. The row then says "✨ AI is reading the CV…" until name, contact, experience, education and languages are filled in; "⚠ CV could not be read" means the AI failed and you fill in the fields yourself.
- {{ui:+ Add person}}: first and last name, email, phone, voice part and, for choir applicants, the choir. A CV can be uploaded to the person later.

## The applicant

Click a row to open the applicant. The form holds name, contact, {{ui:Voice part}}, the choir, the audition or voice check date and time (it "shows in Services" as an audition appointment), the {{ui:Area}} (moving someone between the two areas), the {{ui:Rating}} as one to five stars, the status, {{ui:Private notes}}, and for a CV the lists of experience, education and languages, which you can edit entry by entry. The CV itself is shown beside the form; a PDF can be annotated with {{ui:✏️ Mark up}}. Every change is saved as you make it.

- {{ui:✨ Read CV again}} lets the AI fill empty fields again ("only empty fields are filled").
- {{ui:🗄 Archive}} and {{ui:↩ Restore}} move the applicant out of and back into the active list; {{ui:Delete}} removes the applicant with CV and notes for good ("Archiving keeps everything instead.").
- For choir applicants the form adds the voice check report (previous choral experience, years of voice study and with this church, instruments, range, part assigned, quality, intonation, comments); {{ui:🖨 Print}} prints it, and {{ui:🖨 Report}} in the toolbar prints the reports of everyone in the list.

### Email an applicant

{{ui:✉ Contact}} opens the email window (the applicant needs an email address first). Pick the purpose: for section leaders "Application received", "Invite to audition", "Ask for more info", "Offer the position" or "Kind decline"; for choir applicants "Thanks for your interest", "Invite to voice check", "Ask about experience", "Welcome to the choir" or "Kind decline". {{ui:✨ Write with AI}} drafts subject and message from the purpose, the applicant's data and your {{ui:Extra instructions for the AI (optional)}}; edit them and choose {{ui:Send}}. The email leaves through your account or the church's (see [Email Sending](/help/settings/email-sending)); the date of the last contact is shown in the list. Setting the status to Audition without a date shows the tip to set the time first and then use "Invite to audition".

### Add to the choir

{{ui:➜ Add to choir}} (choir applicants) creates the person as a user if needed, puts them into the chosen {{ui:Choir}} with their {{ui:Voice}}, and, with {{ui:Archive the audition afterwards (status “Joined”)}} ticked, archives the audition. See [Add and manage choir members](/help/choirs/members).

## Audition days

The strip above the list holds the audition days of the area: {{ui:👥 All applicants}} shows the list, a day's chip opens it, {{ui:+ Audition day}} creates one. A day has a {{ui:Title (shown on their page)}}, {{ui:Date}}, {{ui:First audition at}}, {{ui:Minutes per person}} and {{ui:Number of times}} (a preview shows the resulting times), {{ui:Location}} and a map pin, an optional welcome text, the audition program (pieces or tasks, with a note, a part and music linked from the archive, so the applicants can download it), {{ui:Test audition (not shown in Services or the calendar)}} and, later, {{ui:Booking closed (links show the time only)}}.

In a day's view:

1. {{ui:+ Invite applicants}} adds applicants from the list to the day; each gets a personal link ({{ui:Copy personal link}}) and can pick a free time on their page, or you assign a time in the list ("— no time —", taken times are marked).
2. {{ui:✉ Send booking links}} emails the selected applicants their link with a subject and message you can edit ("3 links sent"); a single person's link can be sent from their row.
3. {{ui:📘 Booklet}} creates one PDF: the schedule with all times, names and contacts, an evaluation sheet for each person (program, notes), their CV right after it, and all audition music at the end; "Also people without a time yet" includes the unbooked ("Booklet ready — 24 pages").
4. {{ui:✎ Edit}} changes the day, {{ui:✎ Change pieces}} the program; {{ui:+ Test people}} (test auditions only) adds made-up applicants with your email address to try the booking page.

Deleting a day keeps the invited applicants in the list and clears their times; test people are deleted with it. Booked auditions appear in Services as appointments, except for test auditions.
