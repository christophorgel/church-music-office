---
title: Ask cantors and organists whether they can take a service
summary: The 📞 requests of a service: who was asked, who declined, who said yes, with a personal request email whose Yes and No buttons answer straight into the app.
audience: [staff, admin]
order: 50
related: [Services, dialog:funeral, dialog:wedding, Settings/users, Settings/mail]
---

For a funeral, a wedding or any service that still needs a cantor or organist, the 📞 button next to the cantor or organist in the Services list opens the "Cantor requests" or "Organist requests" window. It lists the people who can take the role and, for each, where you stand: "⏳ Asked", "✗ Declined" or "✓ Yes". Click a name to write a personal request email, or 💬 next to it to send a text from your phone or Mac; with the {{ui:Add “Yes, I can” / “Sorry, I can't” buttons}} option, the answer from the email lands in the window by itself. {{ui:Assign}} enters someone who said yes as the service's cantor or organist.

<!-- more -->

## Who may do this

Everyone with the Services right or the Admin right can open the window, set statuses and send requests. The request emails are written by you, so your account must be able to send: either your own Google account connected through "Sign in with Google", or the church's standard account if your account may use it. The window asks you to connect Google when that is missing. See [Email Sending](/help/settings/email-sending).

## The window

The table lists the cantors or organists with a status column and three buttons: ⏳ ({{ui:Asked, waiting for an answer}}), ✗ ({{ui:Declined}}) and ✓ ({{ui:Said yes}}); ⌫ ({{ui:Clear}}) removes a status again. The person currently entered on the service is marked "assigned". A person whose cantor availability rules out this service (see [Manage users](/help/settings/users#the-roles-tab)) is greyed out with the reason, and people the list would normally hide stay visible once they have a status. An answer that came in through the email carries ✉ ("Answered by email").

## Send a request

1. Click the person's name. A form opens below the table, addressed to their email ("no email address" if they have none; then the request cannot be sent).
2. The {{ui:Subject}} and {{ui:Message}} are prefilled: "Hi Sarah, I have an upcoming funeral on Sat, Nov 7 @ 10am. Would you be available to fill in as cantor?", followed by your email signature if you have one.
3. Leave {{ui:Add “Yes, I can” / “Sorry, I can't” buttons — the answer lands here automatically}} ticked so the email carries the two buttons.
4. Choose {{ui:Send}} ("Request sent to Sarah Johnson"). The status changes to "⏳ Asked".

The email goes out from your account. If your Google connection has expired, the app says so and the request is not sent.

## Send a text instead

People with a phone number in their profile have a 💬 next to their name. The tip above the table says so: {{ui:Click a name to write a request email, or 💬 to send a text from your phone or Mac.}}

1. Click 💬. The Messages app of your device opens with the person's number and the request already written: the same text as the email, ending with your first name instead of your signature.
2. Check the text and send it in Messages. On an iPhone or a Mac it goes out from your own number, as an iMessage when the other person has an iPhone, otherwise as a text message. On a computer without Messages, your browser may ask which app to use.
3. If the person had no status yet, the window sets "⏳ Asked".

When you have already opened the email form and changed the text, {{ui:💬 Text instead}} next to {{ui:Send}} opens Messages with your text instead of sending the email.

A text has no Yes and No buttons. The answer comes to your phone, so set ✓ or ✗ in the window yourself. The app does not send texts on its own: you always send them in Messages.

The 🎤 window for extra singers at a special Mass has the same 💬 next to each singer who has a phone number. Its text is the request message with the singer's first name.

## How the answer comes back

The two buttons in the email lead to a page that needs no sign-in. "Yes, I can" sets "✓ Yes" and thanks the person ("Wonderful — we have noted that you can sing for the funeral on …"); "Sorry, I can't" sets "✗ Declined" and is final: the Yes link does nothing afterward ("You have already let us know that you are not available …"). After the day of the service the link says "This request has passed". With every answer the music director gets a short email saying who said yes or declined, with a reminder to assign them in Services.

## Assign the person

When someone has said yes and is not yet entered on the service, {{ui:Assign}} appears in their row. It sets them as the cantor or organist of the service in the Services list (the month of the service has to be open in the list; otherwise the app says "Please open the month of this service in the list first."). For a funeral, assigning the cantor also triggers the funeral cantor notification if it is switched on under [Automations](/help/settings/automations).

Requests are kept per service and role; the list shows the requests of the last 60 days and everything coming up.
