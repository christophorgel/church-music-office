---
title: Keep the parish's chart of accounts
summary: Settings → Chart of Accounts: the account numbers from Finance that budget lines, payroll codes and choir payments pick from.
audience: [admin]
order: 70
contexts: [Settings/accounts]
related: [Settings, Budget, Settings/timesheets, CheckRequests, Choir]
---

{{ui:Chart of Accounts}} is the list of the parish's account numbers from Finance. Budget subcategories, payroll codes and choir payments pick their account from this list; numbers are not typed in anywhere else. Each row has the number, an editable {{ui:Name}}, its {{ui:Type}} (Income or Expense), how many places use it, and an {{ui:Active}} switch. {{ui:+ Add account}} adds a number. An account in use cannot be deleted; switch it off instead.

<!-- more -->

## Who sees it

Everyone who can open Settings sees the list. Changing it needs the Admin right.

## The list

Accounts are sorted by number. A group heading (an account that only groups others) is shown as a bold row. For every other account:

- {{ui:Account}}: the number, for example 6408.07. It cannot be changed; add a new account instead.
- {{ui:Name}}: edit it in place; it is saved when you leave the field ("Saved"). It cannot be empty.
- {{ui:Type}}: "Income" or "Expense".
- {{ui:Used by}}: how many budget subcategories, payroll settings and choirs are on this account. Point at the number to see which ("Payroll: wedding", "Choir: Parish Ensemble", the names of the budget lines).
- {{ui:Active}}: an inactive account can no longer be chosen, but stays where it is already used. The row is greyed out.
- ✕ ({{ui:Delete account}}) appears only for an account nothing uses. It asks "Delete account 6408.07 “…”?".

## Add an account

1. At the bottom, enter the number ("Number, e.g. 6408.07") and the {{ui:Name}}, and choose {{ui:Expense}} or {{ui:Income}}.
2. Choose {{ui:+ Add account}}.

Both fields are required ("Please enter number and name"), and a number that exists already is refused ("Account 6408.07 already exists").

## Where the accounts are used

- Each budget subcategory has exactly one account; see [Budget](/help/planning/budget).
- Payroll codes and the check request table pick their account here; see [Payroll & Timesheets](/help/settings/payroll).
- A choir or ensemble that pays its members per service has its own account (Choirs → Edit); see [Manage your choirs](/help/choirs/manage).
