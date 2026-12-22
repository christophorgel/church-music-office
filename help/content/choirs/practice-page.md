---
title: Give your choir a practice page
summary: Switch on the practice page, fill its archive, send every member a personal link, see what they open, and know what the page shows them.
audience: [staff, musician]
order: 40
related: [Choir, dialog:choir, Services, Archive, Settings/emails, Settings/automation]
---

The practice page is a private web page for choir members: scores, recordings, practice files and videos for the next rehearsal and Mass, and an archive of pieces to keep working on. Members open it from a personal link in a choir email, without signing in. Switch it on per choir with {{ui:Practice page for members}} in the choir's {{ui:Edit}} dialog; then {{ui:Practice}} on the choir page opens its settings: the archive, a welcome text, {{ui:Preview}}, {{ui:Email link}} and who opened their page. Write `{PracticeTracks}` in any email and each recipient gets their own link.

<!-- more -->

## Switch it on

1. Open the choir in Choirs and choose {{ui:Edit}}.
2. Tick {{ui:Practice page for members}} and choose {{ui:Save Choir}}. This switch needs the Admin right.
3. The {{ui:Practice}} button appears on the choir page. Ensembles have no practice page.

The settings window shows "Page is on" or "Page is off" at the top and until when links sent now are valid.

## What the page shows a member

The page greets the member by first name ("Hi Anna, here is everything to prepare for our next Mass and rehearsal.") and shows, for every choir with a practice page they are an active member of:

- The welcome text, if you wrote one.
- "Next Mass": date, time and warm-up time, and the choir folder PDF of that Mass to open or download. Until the folder is generated it says "The choir folder for this Mass is not ready yet."
- "Next rehearsal": the next rehearsal that is not cancelled (a rehearsal marked as cancelled in Services is skipped), with date and time, the remarks of the rehearsal, the service music folder it rehearses for, and one card per planned piece with its time slot. A card opens to the score, the recordings, the practice files and the videos. Without pieces it says "The rehearsal plan is not published yet."
- "Practice archive" ("Keep working on"): the pieces of the archive by title; a click shows the piece with its files.

For each piece the page offers one score PDF (the octavo or choir score if there is one, otherwise the piano/organ part or the full score), the recordings as players laid out by voice (S, A, T, B), a download of all recordings as a zip, practice files such as MIDI or MusicXML, and YouTube or other links. Only files of the kinds the archive knows are shown; see [Files of a piece](/help/archive/piece).

Everything comes from the Archive and from Services: the pieces of the rehearsal, the music of the Mass and the folders. Fix something there and the page shows it on the next visit.

## The practice archive

In the settings window, {{ui:Practice archive}} lists the pieces of the page. Pieces of this choir's Masses, concerts and rehearsals in the next two months are in it automatically (from a Mass or concert only the pieces of the archive category Choir and pieces of other categories that have an Octavo file, so organ works and hymns of the program are left out; from a rehearsal everything that is rehearsed) and show a badge with the next Mass or concert ("⛪ Mass · Sun, Nov 15"). They cannot be removed and disappear by themselves when the date is past. Pieces of a One & Done choir are left out.

To add more:

1. Type in {{ui:Add a piece}} (title, composer or both, for example "forrest child"). Without a search word the list shows the pieces recently rehearsed or scheduled for this choir.
2. Choose a piece or press Enter; {{ui:+ Add}} adds it, the list stays open for the next one. Pieces already in the archive say {{ui:In archive}}. The counters on each row show scores, recordings and videos.
3. The cross on a row removes a piece you added yourself ("Remove … from the practice archive?").

A piece you added for a Mass or concert is removed automatically once that date is over, unless you added it after the date (then you meant to keep working on it).

## Welcome text and this week

- {{ui:Welcome text}}: a short note for the singers, shown at the top of their page. It saves as you type.
- {{ui:This week on the page}} shows what the page will show: {{ui:Next Mass}} with whether the choir folder PDF exists ("⚠ No choir folder PDF yet — generate the Choir folder for this Mass, otherwise members see nothing here"), and {{ui:Next rehearsal}} with its pieces and a warning "⚠ no files" for pieces without files.

## Send the links

{{ui:Email link}} opens the email window with all active members who have an email address, a subject naming the rehearsal, and a text that contains `{PracticeTracks}`. When the mail is sent, each recipient receives a button "Open your practice page" with their own link in place of the placeholder. Choose {{ui:Send email}}.

You can put `{PracticeTracks}` into any email, also into the automation drafts, with the same effect. A recipient the app does not know as a user gets the email without a link. A substitute who is not in a choir with a practice page gets a link to the choir the mail is about.

- A link is valid until two hours after the start of the member's next rehearsal that is not cancelled (if that is at least six hours away), otherwise for seven days, and never longer than 14 days.
- A new link makes the member's older links stop working. The old one then says "A newer link has been sent" and points to the latest choir email.
- The link is personal. The page says so in its footer, and every visit and download is recorded.

## See who opened the page

{{ui:Who opened their page}} opens a table with {{ui:Member}}, {{ui:Last link sent}}, {{ui:Opened}} (how often and when last) and {{ui:Files}} (downloads, and the number of devices). Substitutes who got a link are marked "guest". Click a row to list the single visits and downloads with time and piece. Below, "Mailings (last 8 weeks)" sums up how many opened each mailing.

## Preview

{{ui:Preview}} opens the page as members see it for this choir, with a link that works for two hours and the banner "Preview · this is how members see their page".

## Who may do what

Administrators and everyone with the Choir right can open the settings window, change the archive and the welcome text, send the links and see the statistics. Switching the page on or off in the choir dialog needs the Admin right. Members need no account access at all: the link is enough, and a deactivated account's link stops working ("Account not active").
