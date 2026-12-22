---
title: Ask for a check or a reimbursement
summary: Create a check request with its items and receipts, submit it for the music director's signature, download the signed form; and how approvers approve, return or undo a request.
audience: [staff, musician, admin]
order: 30
contexts: [CheckRequests]
related: [Budget, Timesheets, Dashboard, Settings/users, Settings/accounts]
---

Check Requests is in every sidebar. Here you ask the parish for a check: to be reimbursed for what you paid for the music program, or, as an administrator, to pay someone else. Choose {{ui:+ New Check Request}}, fill in who the check is payable to, the reason and up to 8 items with their receipts, then choose {{ui:Submit for approval}}. The music director approves the request with a signature and you get an email. Then open the request under {{ui:History}}, choose {{ui:Download / print PDF}}, print the form with the receipts behind it, and hand it in at the parish office.

<!-- more -->

## Who sees what

Everyone who is signed in has the Check Requests tab and sees their own requests. A few people also see everyone's requests and approve them: administrators without the Admin limit "May not approve check requests", and the person stored as the music director. The Assistant role comes with that limit, so an assistant submits requests but does not approve them. See [Who sees what](/help/getting-started/roles-and-access).

Without the Admin right, a check can only be made payable to you. Administrators can make it payable to any person in the user list or add a new person.

## The screen

The left column has three lists:

- {{ui:My drafts}}: your requests that are still open or were returned to you. Empty: "No open drafts".
- {{ui:To approve}}: only for approvers. The submitted requests of everyone, oldest first. Empty: "Nothing waiting".
- {{ui:History}}: requests that were submitted or approved, newest first. Approvers see everyone's, you see your own. Empty: "Nothing yet".

Each entry shows the title, the total, the number of items and, for drafts, the number of receipts. The request itself opens on the right, with its status next to the title and the total at the bottom.

## Statuses

| Status | What it means |
| --- | --- |
| Draft | You are still working on it. Only you can see it. |
| Returned | The approver sent it back with a note. Change what is asked and submit it again. |
| Waiting for approval | Submitted. You cannot change it while it waits, but you can take it back with {{ui:Withdraw}}. |
| Approved | Signed by the approver. Download the PDF, print it and hand it in. |
| Submitted (old form) | A reimbursement submitted before the current form existed. Its PDF uses the old form. |

## Create a request

1. Choose {{ui:+ New Check Request}}. A draft opens, titled "Check Request" with today's date.
2. Change the {{ui:Title}} if you like, for example "September music purchases". {{ui:Notes (optional, not on the form)}} is for you only; it is not printed and not shown to the approver. Everything you type is saved by itself after a moment.
3. Under "Check payable to" the check is made out to you. Below your name is your address. If it says "No address yet — please add it.", choose {{ui:Add address}} and fill in {{ui:Street}}, {{ui:City}}, {{ui:State}} and {{ui:Zip}}. {{ui:Edit address}} shows the same fields later. When you submit, the address is also stored in your account, so your next request has it.
4. Check the {{ui:Date needed}}. It is set to one week from today.
5. Enter the {{ui:Reason for payment}}, for example "Reimbursement for music purchases, Sept 2026". The request cannot be submitted without it.
6. Under {{ui:Check delivery}} choose {{ui:Mail to address}} or {{ui:Pick up at office}}. For pick-up, no address is needed; the address line then says "No address (not needed for pick-up)."
7. Add the items (see below) and their receipts.

### Administrators: pay someone else

Administrators see "Person requesting" with their own name and a {{ui:Payable to}} field with the search "Search a person…". Pick the person who gets the check; their address is filled in from the user list. The person does not need app access: the user list is the parish's list of people.

If the person is not in the list, choose {{ui:+ New person}}, enter {{ui:First and last name}} and the address, and choose {{ui:Save person}}. The app answers that the name was "added to the people list (no app access)" and selects the person. A name and an address with street and city are required for that ("Name is required", "Address and city are required").

## Items and receipts

The form has room for 8 items. Each item is one line under "Office use only" on the printed form.

1. Choose {{ui:+ Add Item}}. A row appears with {{ui:Date}} (today), {{ui:Vendor / payee}} (for example "Amazon, GIA Music") and {{ui:Amount}}.
2. Fill in the row. It is saved by itself. The total at the bottom follows your amounts.
3. Under {{ui:Receipts}}, choose {{ui:+ Add}} and pick one or more files, or drop them on "Drop files here". PDF and images (JPG, PNG, WebP, GIF) up to 8 MB each are accepted. The app confirms each file with "Uploaded: " and its name. Files of another type are "Skipped (only PDF or images)", larger ones "Skipped (larger than 8 MB)".
4. Click a receipt to open it. The × next to it removes it after you confirm "Remove this receipt from the draft?" with {{ui:Remove}}.
5. The trash can at the end of a row removes the item. If the item has receipts, the app asks "Remove this item and its … receipts?" first.

When the eighth item is there, {{ui:+ Add Item}} is greyed out and the row says "8 of 8 items — the form is full. Start a new check request for more."

### Receipts in euros

If a receipt is in euros, choose {{ui:€}} next to the amount. A small window "EUR → USD" opens with the {{ui:Receipt date}} and the {{ui:Amount in EUR}}. The app looks up the European Central Bank rate for that day (a weekend or holiday uses the last weekday and says so) and shows the result in dollars. {{ui:Apply}} writes the dollar amount into the row and confirms "Converted: €… → $…". Under the amount you then see the original euro amount and the rate. If you change the amount by hand afterwards, that note goes away.

## Delete a draft

{{ui:Delete Draft}} removes the open draft with all its receipts after you confirm "Delete "…" and all its receipts?" with {{ui:Delete}}. The app answers "Draft deleted". This is for drafts you have not submitted yet.

## Submit the request

1. Choose {{ui:Submit for approval}}. The app first checks the request and tells you what is missing: "Please choose who the check is payable to (or save the new person first)", "The payee needs an address (street and city) — or choose “Pick up at office”", "Please enter the reason for payment", "Add at least one item" or "Every item needs a date, a vendor/payee and an amount".
2. Confirm "Submit check request". The box repeats the payee, the total and the number of items and says: "The Music Director gets it for approval — you can't change it while it waits." Above $2,000 it adds that the Director of Finance and/or the Pastor must approve as well.
3. Choose {{ui:Submit}}.

The app answers "Submitted — the Music Director has been notified". The request moves to {{ui:History}} with the status "Waiting for approval" and the note "Submitted — waiting for the Music Director’s approval." The approver gets an email, "Check request to approve: " with your name and the total, listing the request and its items, and a notification in the app.

While it waits, you can choose {{ui:Withdraw}} to take it back: "Withdrawn — you can change the request again." The request is a draft again. You can also choose {{ui:Preview PDF}} to see the form as it stands.

## When a request comes back

If the approver returns the request, it is back under {{ui:My drafts}} with the status "Returned" and a yellow note: "Returned by the Music Director:" followed by what to change, and "Please change what is needed and submit again." Edit the request and choose {{ui:Submit for approval}} again.

## After approval

The request shows "Approved by" the approver's name and the date, and "Print the PDF (form with signature + receipts) and hand it in." You also get an email, "Your check request was approved" with the total, that lists the request and asks you to print the signed form and hand it in at the parish office.

1. Open the request under {{ui:History}}.
2. Choose {{ui:Download / print PDF}}. The PDF opens in a new tab; if your browser blocks the pop-up, it is downloaded instead. Its name is the submission date, "Check Request" and the payee's name.
3. Print it and hand it in at the parish office.

The PDF is the parish's check request form on one page: who requests, who is paid and where the check goes, the reason, the date needed, one line per item under "Office use only" with the account number and class code from the budget, the total, and the approver's signature with the date. The receipts follow, one page per image or all pages of a receipt PDF. If a receipt could not be added, the app says so: "… receipt(s) could not be added to the PDF: … — please attach them manually."

The approver also sees {{ui:Forward to Finance}} on an approved request. It is greyed out: "Coming soon — digital forwarding is being set up". Until then the printed form is the way.

## Approve requests

This section is for approvers: administrators without the limit "May not approve check requests", and the music director.

Submitted requests wait under {{ui:To approve}}. Click one. It opens for reading with "Submitted by" the requester's name and the date, the payee and address, the date needed, the delivery, the reason and the items with their receipts. Click a receipt to open it.

### Choose the budget category

Each item has a {{ui:Budget}} column with the list {{ui:Choose budget…}}, grouped by the categories of the [Budget](/help/planning/budget). Choose a subcategory for every item. The account behind the subcategory gives the account number and class code printed on the form; see [the chart of accounts](/help/settings/chart-of-accounts). Your choice is saved at once. Without one for every item, approving stops with "Please choose a budget category for every item before approving."

### Approve and sign

1. Choose {{ui:Approve & sign}}. The dialog shows the title and total and says "Your signature goes on the form as supervisor approval." Above $2,000 it adds "Above $2,000 the Director of Finance and/or Pastor must also sign."
2. Sign. If you have a saved signature, it is shown under {{ui:Use my saved signature}}; {{ui:Draw a new one}} lets you draw instead. Without a saved signature you draw right away: "Sign with your mouse, finger or pencil." {{ui:Upload picture}} takes a photo or scan of your signature instead. {{ui:Clear}} wipes the box. Tick {{ui:Save as my signature for next time}} to keep the drawing; it is the same signature Timesheets uses under {{ui:My signature}}. See [Timesheets](/help/planning/timesheets).
3. Choose {{ui:Approve & sign}} in the dialog. An empty box is refused with "Please sign in the box first."

The app answers "Approved — the PDF with your signature is ready". The requester gets the email and a notification. Each item is booked into the Budget as an unpaid item in the chosen subcategory, named after the payee and vendor, with the note "Check Request #" and the request's number. An item dated before July 1 of the current season is booked with today's date and a note that says when it was purchased.

### Return a request

Choose {{ui:Return…}}. The dialog "Return to requester" says who gets the request back and asks "What needs to be changed?". Write a short note, for example "Please add the receipt for the GIA order", and choose {{ui:Return}}. An empty note is refused: "Please write a short note." The app answers "Returned to the requester". The requester sees your note on the request and can edit and submit it again.

### Undo an approval

On an approved request, choose {{ui:Undo approval}} and confirm "Undo approval?": "Your signature is removed and the request waits for approval again." The app answers "Approval removed". The request is back under {{ui:To approve}} and its bookings are taken out of the Budget again.

### Your own requests

As an approver you do not submit your own drafts. In your own draft, the button is {{ui:Approve & sign}} instead of {{ui:Submit for approval}}: the request is checked the same way, you choose the budget category in each row, sign, and it is approved at once. No email is sent to yourself.
