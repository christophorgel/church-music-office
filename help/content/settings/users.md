---
title: Manage users, roles and access rights
summary: Settings → Users: add people, set their roles, access rights and admin limits, pay them, deactivate or delete them, and send a password setup link.
audience: [admin]
order: 20
contexts: [Settings/users]
related: [Settings, Choir, Timesheets, CheckRequests, Dashboard]
---

{{ui:Users}} lists everyone who can sign in or is scheduled for services. Each person has a form with tabs: {{ui:Person}} (name, email, phone, status), {{ui:Roles}} (cantor, choir member, section leader, organist, staff and their fees), {{ui:Access}} (the areas they may open, Admin and its limits), {{ui:Groups}} (their choirs) and {{ui:Payment}}. When someone leaves, deactivate them: services, absences and payroll history stay. A person can only be deleted when nothing refers to them. Access rights can be set for many people at once in the {{ui:Permissions}} view.

<!-- more -->

## Who may do what

Everyone who can open Settings sees the list and can open a person with the eye button ({{ui:View}}). Adding, editing, deactivating and deleting need the Admin right. Access rights, the access role and admin limits can be changed only by the music director, an administrator without limits; for everyone else those controls are disabled with "Only the music director can change access rights."

## The list

The toolbar has a {{ui:Search}} box ("Name or email") and, for administrators, the {{ui:View}} switch between {{ui:Users}} and {{ui:Permissions}}. The filter row narrows the list to {{ui:All}}, {{ui:Admins}}, {{ui:Cantors}}, {{ui:Section Leaders}}, {{ui:Organists}}, {{ui:Choir}}, {{ui:Staff}} or {{ui:Inactive}}, each with its count; the right end says how many are shown, for example "24 of 61".

The table shows {{ui:Name}}, {{ui:Email}} ("No email" when there is none), {{ui:Roles}} as colored pills (Admin, Cantor, Section Leader, Organist, Pianist, Choir, Staff), {{ui:Status}} ("Active", "Inactive", or "Ends 06/30/2027" when a last active day is set) and {{ui:Last seen}}, the last time the person had the app open ("Never" otherwise). At the end of a row are the pencil ({{ui:Edit}}), the deactivate or activate button and the trash can.

## Add a person

1. Choose {{ui:Add user}}.
2. On {{ui:Person}}, fill in at least {{ui:First Name}} and {{ui:Last Name}} ("First and last name are required."). Add {{ui:Email}}, {{ui:Birthday}}, {{ui:Phone}}, {{ui:Address}}, a {{ui:Google account (if not the email above)}} for signing in with Google, and a {{ui:Family / CC email (gets a copy of every email)}}, for example a scholar's parents.
3. Set the roles and access as described below.
4. Choose {{ui:Create user}}.

The app refuses an email address that another account already uses ("The email address … is already used by another account …") and warns about a person with the same name: "A user with the same name already exists. Create this user anyway?" with {{ui:Create anyway}}. After creating someone with an email address, it offers to send them a password setup link right away (see below).

## The Person tab

- {{ui:May send via the standard account}}: without their own Google account, emails this person writes go out from the church's standard account as "Name via …", with replies to their own address. A connected Google account always wins. See [Set up email sending](/help/settings/email-sending).
- **Status.** {{ui:Active member}} ticked means the person can sign in and is in their choirs. {{ui:Last active day}} sets a date: the person stays active and in every choir, keeps getting group emails until that day, and the nightly job then deactivates them. Clearing {{ui:Active member}} deactivates at once and removes the person from all choirs. Services and statements up to the cutoff are kept either way.
- **Instruments.** Tick what the person plays, or type {{ui:Other instruments}}. They are suggested when you add the person as an additional musician in attendance.
- **Sign-in.** {{ui:Send password setup link}} emails the person a link to choose their own password; it is valid for a limited time, and a new link replaces the old one. The button needs an email address and an active account. You confirm with {{ui:Send link}}; the app then says "Password setup link sent to …".

## The Roles tab

Tick the roles: {{ui:Admin}}, {{ui:Cantor}}, {{ui:Choir Member}}, {{ui:Section Leader}}, {{ui:Organist}}, {{ui:Pianist}}, {{ui:Staff}}, {{ui:Substitute}}. Roles are not access rights: they say what the person does, and the app uses them in the Services, Choirs and Absences areas and in payroll.

- Cantor and Section Leader are kept in step with the groups "cantors" and "section leaders" in Choirs: setting the role puts the person into the group, leaving the group clears the role. The message after saving says what was changed, for example "role Cantor set".
- **Payroll** appears for cantors, section leaders and organists: {{ui:Service fee (USD)}} and {{ui:Rehearsal fee (USD)}}. Leave them empty to use the default fees from [General → Payroll](/help/settings/general#payroll); the defaults are shown under each field. A fee entered here applies to every role the person is paid for; enter 0 for someone who is not paid. Staff members are not paid through payroll.
- **Cantor availability** appears for cantors: whether to ask them for {{ui:Weddings}} and {{ui:Funerals}} ("Yes" or "No — don't ask"), which {{ui:Masses}} they take ("All masses", "Evening masses only (from 4 pm)", "No masses"), a {{ui:Note}}, and busy times by weekday and hours ({{ui:+ Add busy time}}). Services then lists the person under "Not available" for services that do not fit, and the request window greys them out.

## The Access tab

{{ui:Access role}} sets the areas in one step. Choosing a role ticks exactly the areas of that role and clears all others; Admin and the admin limits change only where the role defines them. The roles are:

| Role | What it gives |
| --- | --- |
| {{ui:Assistant}} | Everything like an admin, but no deleting organ pieces, no approving check requests, no changing access rights. |
| {{ui:Office Admin}} | Views all services, Choirs, Archive, To-Do and Org Chart; submits check requests. |
| {{ui:Bulletin}} | Views Services and uses "Download All" for the bulletin; no emails, no AI. |
| {{ui:Cantor}}, {{ui:Section Leader}}, {{ui:Office}} | Dashboard and Services. |
| {{ui:Choir member}} | No areas: choir members use the phone app and the practice page. |
| {{ui:Custom}} | No role; only the areas ticked below. |

Below the role, the areas are grouped as {{ui:General}} (Dashboard, Services, Archive, To-Do, School Mass), {{ui:Choir}} (Choir, Absences Choir) and {{ui:Administration}} (Settings, Budget, Private, Warm-ups, Archive editing, Music Editor, Org Chart). Without Admin, an area can only be viewed.

**Admin limits** appear when Admin is ticked: {{ui:May not approve check requests}}, {{ui:May not change access rights}}, {{ui:May not delete services}}, and {{ui:May not delete pieces in}} followed by the archive categories to protect. An admin with limits can do everything else; only the music director can set limits. Two more limits apply to anyone: {{ui:May not send emails}} and {{ui:May not use AI}}. [Who sees what](/help/getting-started/roles-and-access) explains what each right and limit means in the app.

Changed rights take effect at the person's next sign-in.

## The Groups and Payment tabs

{{ui:Groups}} lists the choirs and groups with a checkbox each; the change is applied when you save. Removing a group keeps the record and moves the member to the group's inactive members, so a later return does not create a second entry. See [Add and manage choir members](/help/choirs/members).

{{ui:Payment}} (administrators, existing users only) holds how the person is paid: {{ui:Payment method}} (or "— none: volunteer (no timesheet, no check request) —"), {{ui:Valid from}} and {{ui:Valid until}}, {{ui:Employer (if employed elsewhere)}}, {{ui:Name for accounting (if different)}}; the person's own rate per payroll code (empty means the standard rate of the code); the payroll code per role where the person differs from the standard; whether the person is paid per group ("Volunteer (not paid)", "Paid – cantor rate", "Paid – ensemble rate", "Cantor of the Mass (paid as cantor)"); the choirs the person leads; and {{ui:Notes}}. The codes and standard rates come from [Payroll & Timesheets](/help/settings/payroll). What the person then sees is described in [Timesheets](/help/planning/timesheets).

## Deactivate, activate, delete

- The deactivate button asks "Deactivate …?" and explains: "They can no longer sign in and are removed from all choir groups. Services, absences and payroll history are kept. You can activate them again at any time." Confirm with {{ui:Deactivate}}. You cannot deactivate yourself.
- Activating an inactive person works at once; "Choir groups are not restored automatically."
- The trash can is enabled only when nothing refers to the person. Otherwise its tooltip says "Used by 12 services, 2 choir memberships — deactivate instead" (or "Usage could not be checked — deactivate instead"). Deleting asks "Delete … permanently?" with "Nothing refers to this user. This cannot be undone." and {{ui:Delete}}. You cannot delete yourself.

## The Permissions view

Administrators can switch the toolbar to {{ui:Permissions}}: a matrix with one row per person and one checkbox per area, plus {{ui:Admin}}. "Tick the modules each person may open." Changed cells are highlighted and saved together with {{ui:Save changes}}; {{ui:Discard}} drops them. "Unsaved permission changes for 3 users" reminds you of what is open. The {{ui:Preset}} column applies an access role to a row ({{ui:Apply…}}), with the same effect as in the form; the row then shows the role and a 🔒 line with the limits, for example "no organ deletes · no check-request approval · no access rights". You cannot remove your own admin access. After saving, "Permissions saved for 3 users. They take effect at the next sign-in."
