---
title: What the AI assistant can and cannot do
summary: The ✨ assistant answers questions about your services, archive, liturgy and this manual; it reads, it suggests, and it writes only the readings of a service.
audience: [admin, director]
order: 60
related: [Dashboard, Services, Archive, Insights, Settings/general, dialog:mass]
---

The **✨** button at the bottom right opens the {{ui:AI Assistant}}. It is there for administrators whose account may use the AI features. Ask it in plain language about services, the archive, the liturgical calendar or how the app works. It looks things up with read-only tools and answers from what it finds. Its suggestions are suggestions: check them. It can write one thing, the readings of a service. It sends no emails, makes no payments and changes nothing else. What you type and what the tools return go to Anthropic (Claude), billed to the parish's key or the server's account.

<!-- more -->

## Who sees it

The **✨** button appears for administrators only, and not for an administrator whose account has the limit "no AI" (the Bulletin role has it, see [Who sees what](/help/getting-started/roles-and-access)). The server checks the same limit for every AI request; without the right it answers "AI features are not enabled for your account".

AI has to be set up for the church. If it is not, every AI feature answers "AI is not set up. An admin can add an Anthropic API key under Settings → General → AI (Claude)." See [Costs and setup](#costs-and-setup).

## The panel

Choose **✨** to open the panel on the right side of the screen. Its header shows three tabs, {{ui:Chat}}, {{ui:Search}} and {{ui:Insights}}, a button to pop the panel out as a window ({{ui:Pop out as window}}, then {{ui:Dock to side}} to put it back) and {{ui:Close}}. A popped-out window can be dragged by its header.

- Ctrl+K (Cmd+K on a Mac) opens the panel on the Search tab.
- Escape closes it.
- The app remembers whether the panel was open, and keeps the last 20 messages of the chat in this browser. They are not stored on the server.

## Chat

The Chat tab greets you with "Hi! I'm your music director assistant. Ask me about your services, choir members, repertoire — or ask me for suggestions." Type into {{ui:Ask me anything…}} and press Enter, or choose the arrow button ({{ui:Send}}). Shift+Enter starts a new line. You can write in English, German or Spanish; the assistant answers in your language.

While it works, a thinking bubble is shown and the input is locked. If the request fails, the message says why and offers {{ui:Try again}}. "Timeout — the assistant did not respond in time." means it took longer than two and a half minutes; try again or ask something smaller.

### What it can look up

The assistant has a fixed set of tools. Each one reads a narrow slice of the app's data; none of them runs free queries:

| It can | With |
| --- | --- |
| List the services of a date range, with type, feast, cantor, main hymns and readings | `list_services` |
| Find a person by name, with voice part and when they last had the app open | `get_user`, `list_users_online` |
| Search the archive by title, composer, category, liturgical use, cycle, tune, difficulty or voicing, and say in which hymnal or shelf a piece is | `search_works`, `search_archive`, `search_tunes` |
| Say when a piece was last sung | `service_history_for_work` |
| Give the feast, season, color, lectionary cycle and readings of a date | `get_liturgical_context` |
| Suggest choir pieces for a Sunday from the director's curated collection | `get_choir_suggestions` |
| Count rows in a few tables (services, people, composers, works, absences; budget items only with the Budget right) | `count_records` |
| Read a setting of the church | `get_app_config` |
| Search the public web and read a page it found | `web_search`, `fetch_url` |
| Search this manual and read a page of it, including the notes your church added | `search_help`, `get_help_page` |

So you can ask "What do we sing on the 17th Sunday in Ordinary Time?", "Which of our hymns use HYFRYDOL?", "When did we last sing the Rutter Gloria?", or "How do I reset a password?". For questions about the app the assistant is told to read the manual first and to link the page it used; if the manual has no answer, it is to say so rather than invent steps.

It sees what an administrator sees. It does not read passwords, and it cannot read the emails you sent.

### What it can write

The assistant has exactly one tool that changes data: `update_service_readings`. It writes the first reading, psalm, second reading, Gospel and the service's own Gospel verse of **one service**, and nothing else. It needs the Admin right. When a reading changes, the service's AI overview is written again. After a change, reload the Services tab to see it.

Everything else it may only describe. If you ask it to change a hymn, a cantor, a feast, a person or a setting, it points you to the button in the app that does it.

### What it cannot do

- Send emails, in your name or the church's. Emails are written and sent by you; see [Email the music and the schedule](/help/services/email-music).
- Pay, approve or submit anything: no check requests, no timesheets, no budget lines.
- Create, move or delete a service, a piece or a person.
- Change access rights or settings.
- Remember the conversation on the server. The history lives in your browser only.

### Suggestions are suggestions

The assistant is told to look in the parish's own archive before it suggests music, and to say why a piece fits the readings. Even so, it can misread a date, pick a piece you do not have in the right voicing, or state something about a composer that is wrong. It cites web sources as links at the end of a sentence; open them when it matters. Before a suggestion goes into a service, check it against the archive entry and the readings of the day.

## Search

The Search tab "Searches all tables in natural language", for example "all Easter hymns we didn't sing last year". Type the question into {{ui:What are you looking for?}} and choose {{ui:Search}}. While it runs, the list says "Searching…". The answer is a one-line summary followed by the rows it found, each group marked "via" the tool that found it, ten rows per group. It uses the same read-only tools as the chat and writes nothing.

## Insights

The Insights tab shows a handful of short cards about the coming and past services, substitutions and repertoire trends. They are written by the AI from the app's statistics once a day and kept for 24 hours, so opening the tab again does not cost another request. "Loading insights…" shows while they are fetched.

## Costs and setup

- **Key.** Under {{ui:Settings}}, {{ui:General}}, in the card {{ui:AI (Claude)}}, an administrator enters the parish's own {{ui:Anthropic API key}} and chooses {{ui:Save & test}}. The key is checked with Anthropic before it is saved, stored on the server only and never shown again; the card then says whose key is in use, masked. {{ui:Test connection}} checks it again later, and {{ui:Remove key}} takes it out, after "Remove the parish Anthropic key? AI features stop working unless another account is configured on the server." Without a parish key, the AI runs through the account configured on the server (Amazon Bedrock); without either, AI is off.
- **Limit per person.** Each person may make 60 AI requests an hour. Beyond that the assistant answers "AI rate limit exceeded (60/h). Please retry later."
- **Usage and costs.** {{ui:Insights}}, tab {{ui:AI Usage}}, lists every AI feature of the app with its calls, tokens and estimated cost for the chosen period, a monthly trend per feature, and a {{ui:Monthly budget}} you can set with {{ui:Save}}. The budget is a marker: the card turns amber as it fills and shows "Over budget" when it is passed. It does not switch the AI off.

## Where the data goes

Your question, the conversation so far and whatever the tools return (service rows, archive entries, names of people, pages of this manual) are sent to Anthropic's Claude over an encrypted connection, either with the parish's key or, when there is none, through the server's Amazon Bedrock account in the EU region. The app keeps a technical log of each request with the person, the feature, the model, the number of tokens and the time taken, which feeds the AI Usage page. It does not store the text of your questions or of the answers on the server.

The same applies to the other AI features of the app, which all use the same connection: repertoire suggestions in a service, sheet music analysis when importing scores, psalm verse extraction, the readings overview of a Sunday, occasion suggestions for choir pieces, AI email drafts, and the drafts the automations prepare. Each is listed on the AI Usage page.
