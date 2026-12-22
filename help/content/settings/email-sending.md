---
title: Set up the account the app sends email from
summary: Settings → Email Sending: Gmail through a Google login, an SMTP server or Microsoft 365, the sender name, the reply-to address and a test email.
audience: [admin]
order: 40
contexts: [Settings/mail]
related: [Settings, Settings/emails, Settings/automation, Services, Settings/users]
---

{{ui:Email Sending}} decides which account the app's emails go out from: schedules, reminders, absence and payment notices, invitations, password resets and automations. The first card says what is in use right now, for example "Emails are sent via Gmail as music@…". Below it you can connect {{ui:Gmail (Google)}} through someone's Google login, save an {{ui:SMTP server}} (any mail server, Gmail and Google Workspace included), or use {{ui:Microsoft 365}} when the server is prepared for it. {{ui:Send test email}} sends a message to your own address to check it works.

<!-- more -->

## Who sees it

Administrators only. Everyone else sees "Only admins can see and change how email is sent."

## What is in use

The card {{ui:Sending}} starts with one line: "Emails are sent via Gmail as …", "… via the SMTP server smtp.example.org as …", or, when the chosen way is not set up, "Emails are set to go via …, but it is not set up yet — no email can be sent. Connect an account below." "(server default)" means the choice comes from the server's configuration, not from this page. The card of the account in use carries the pill "In use".

In the same card:

- {{ui:Sender name}}: shown as the sender for Gmail and the SMTP server; Microsoft 365 uses its own setting. Saved when you leave the field.
- {{ui:Reply-to address}}: where replies go. Leave it empty to send replies to the sending account. {{ui:Use for all emails}} decides how far it reaches: when off, replies to emails someone sends from the app themselves (cantor and service emails) go to that person; when on, the reply-to address applies to those too.
- {{ui:Send test email}} sends a test to your own account's address ("Goes to you@…"). The result is "Test email sent to …. Check the inbox (and the spam folder)." or "Sending failed: …". The button is disabled while no account is ready.

## Gmail through a Google login

Emails go out from the Google account someone uses to sign in to the app. Google only grants permission to send email; the app cannot read the mailbox. The access is renewed every time that person signs in with Google.

1. Sign out and sign in again with {{ui:Sign in with Google}} on the login page, allowing the app to send email. See [Sign in](/help/getting-started/sign-in#sign-in-with-google).
2. Come back to this page and choose {{ui:Send from my Google login}} (your address is shown on the button). The card then says "Sends as … · Google login of …".
3. If another way is in use, {{ui:Use Gmail}} switches to it.

{{ui:Stop using}} disconnects the login after "Stop sending from …?"; if Gmail was in use, sending goes back to the server default, which may not be set up. When a login has stopped working, the card says so: "Google login of … no longer works (…). They need to sign in with Google again." If the page says "Sign in with Google is not set up on the server", the server needs the Google client first.

## An SMTP server

Any mail server that accepts SMTP works, Gmail and Google Workspace included.

1. Enter {{ui:Server}}, {{ui:Security}} ({{ui:STARTTLS (port 587)}}, {{ui:SSL/TLS (port 465)}} or {{ui:None (no login)}}), {{ui:Port}} (filled in to match the security), {{ui:Username}} (usually the full email address), {{ui:Password}} and {{ui:Sender address}}. Leaving the sender empty uses the username when that is an address.
2. Choose {{ui:Save, test & use}}. The app checks the connection and the login before it saves ("Connecting…"), then switches sending to this server: "SMTP server saved — emails are now sent via …".

For Gmail, {{ui:Fill in Gmail's server}} enters smtp.gmail.com with STARTTLS and port 587; sign in with the full Gmail address and an app password (needs 2-Step Verification). The sender address has to be that account or one of its "Send mail as" addresses. A saved password is kept when you leave the field empty ("Saved — leave empty to keep"). {{ui:Use SMTP server}} switches to a saved server, {{ui:Remove}} deletes server and password after "Remove the saved SMTP server and password?".

## Microsoft 365

This card appears only when the server is prepared for Microsoft 365 or it is already in use. It sends in the name of the mailbox set on the server, with app permissions. {{ui:Connect mailbox}} (later {{ui:Reconnect mailbox}}) opens Microsoft's sign-in in a pop-up window; if the browser blocks it, the app says "Your browser blocked the sign-in window. Allow pop-ups for this site and try again." {{ui:Use Microsoft 365}} switches sending to it.

## Who may send

Which account an email leaves from also depends on the person writing it. Someone who signed in with Google and allowed sending writes from their own Google account. Everyone else writes through the standard account set up here, as "Name via …", if their account has {{ui:May send via the standard account}} ticked under [Users](/help/settings/users). A person with the limit {{ui:May not send emails}} cannot send at all. See [Email the music and the schedule](/help/services/email-music).
