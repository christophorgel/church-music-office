---
title: Keep a wishlist of music to buy
summary: Collect choral and organ music you would like to buy from a product link, track whether it is an idea, ordered or acquired, and add it to the Archive once you own it.
audience: [staff, musician]
order: 18
related: [Archive, Choir]
---

The Archive has two wishlists, {{ui:Wishlist Choir}} and {{ui:Wishlist Organ}}, for music the parish does not own yet. Paste the link of a product page, for example from GIA or Bärenreiter, into {{ui:Paste a product link…}} and choose {{ui:+ Add}}: the app reads title, composer, publisher, price and voicing from the page. Each card has a status, {{ui:Idea}}, {{ui:Ordered}} or {{ui:Acquired}}, and {{ui:→ Add to Archive}} creates the piece in the Archive when you have bought it. Everyone with the Archive right can read the lists; adding and changing takes the Admin right or "Archive editing".

<!-- more -->

## Open a wishlist

In the Archive tab, choose {{ui:Wishlist Choir}} or {{ui:Wishlist Organ}} at the top. Each list has its own entries; a piece added under Choir stays there. The address of the tab changes with the list, so you can bookmark it.

If the list is empty it says "No ideas here yet — paste a product link above to start."

## Add an idea

1. Copy the address of the product page in the publisher's shop.
2. Paste it into {{ui:Paste a product link…}} and choose {{ui:+ Add}} or press Enter. The button reads "Extracting…" while the page is read.
3. The new card appears at the top: "Added “Title”."

The hint under the field says what is read: for the choir list "Pulls title, composer, publisher, price & audio preview automatically.", for the organ list "Pulls title, composer, publisher, price & whether it is download or print." The publisher is recognized from the address for GIA, Carus, Oxford University Press, OCP, Hal Leonard, CPDL, Schott, Bärenreiter and Breitkopf & Härtel. From a GIA page the app also takes the audio sample. If a shop blocks the app (some do), it reads title and composer from the address itself and from what the AI knows about the piece.

The link must start with http or https ("Please paste a valid http(s) link."). When the page cannot be read, the app says "Could not read that page." or "Could not add this link."

## What a card shows

- The title, linked to the product page, and the composer. A badge {{ui:📥 Download}} or {{ui:🖨️ Print}} shows the format when it is known.
- Publisher, price in dollars, voicing and product code.
- Your note, if you wrote one.
- ▶ plays the audio sample, when there is one; ⏸ stops it. Without a sample a gray ♪ is shown. Playing works for everyone, even without the right to change.
- The status list and, once the piece is in the Archive, "✓ In Archive".

## Track the status

Each card has a list with {{ui:Idea}}, {{ui:Ordered}} and {{ui:Acquired}}. Choose the one that applies; it is saved at once. The filter tabs above the list, {{ui:All}}, {{ui:Idea}}, {{ui:Ordered}} and {{ui:Acquired}}, show how many cards are in each state and filter the list ("Nothing in this filter." when none match). "Open est. cost:" adds up the prices of everything not yet acquired.

## Edit or remove a card

- ✎ ({{ui:Edit}}) opens {{ui:Edit Item}} with {{ui:Title}}, {{ui:Composer}}, {{ui:Publisher}}, {{ui:Price (USD)}}, {{ui:Voicing}}, {{ui:Format}} ({{ui:Download}}, {{ui:Print}} or none), {{ui:Product code}} and {{ui:Note}}. {{ui:Save}} keeps the changes ("Saved."); {{ui:Cancel}} closes without saving.
- 🗑 ({{ui:Delete}}) asks "Remove “Title” from the wishlist?" and removes the card ("Removed."). This does not touch the Archive.

## Add a bought piece to the Archive

When the music has arrived, choose {{ui:→ Add to Archive}} on its card. The app asks "Create an archive entry for “Title”? The score itself can be imported later once you own it." and, after {{ui:Add}}, creates a piece in the Archive with the title, composer, publisher and voicing of the card: in the category Choir from the choir list, in the category Organ from the organ list. A composer the Archive does not know yet is created with it. The piece is marked as digital only and has no score file yet; it shows ⚠️ in the Library until you attach one.

The card changes to {{ui:Acquired}} and shows "✓ In Archive" ("Added to your Archive."). The button is gone for cards that are acquired or already linked to a piece.

To attach the score afterwards, open the piece in the Library and upload the file, or run [Import scores](/help/archive/import) and choose {{ui:Add file to this work}} when the importer finds the piece as a duplicate.

## Who may do what

- Everyone with the Archive right sees both lists, can filter them and play the samples.
- Adding, editing, changing the status, deleting and {{ui:→ Add to Archive}} need the Admin right or the right "Archive editing" or "Music Editor". Without it, the input field and the buttons are not shown, and the status is plain text.

## If something does not work

| What you see | What to do |
| --- | --- |
| "Could not read that page." | The shop did not answer or returned no product page. Check the link, or try again later. |
| "Could not add this link." / "Could not save." / "Could not update status." / "Could not delete." | The change did not reach the server. Try again; if it repeats, check your connection or your rights. |
| "Could not play the audio preview." | The publisher's sample is not available anymore. Open the product page instead. |
| "Could not create the archive entry." | The piece was not created. Make sure the card has a title and try again. |
