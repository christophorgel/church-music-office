---
title: Fill in the Music Employee Database
summary: The parish office’s “Music Employee Database” spreadsheet as a table you can extend and download as Excel.
audience: [director]
order: 60
contexts: [EmployeeDatabase]
related: [Timesheets, Settings]
---

{{ui:Employee Database}} rebuilds the parish office’s Excel template “Music Employee Database”: one row per employee, one column per rate. It starts with everyone who is paid by timesheet (exempt and non-exempt) and fills in the rates the payroll already knows. After that the table is yours: change cells, add columns to the right, then download it as Excel.

<!-- more -->

## Who sees it

Employee Database appears only in the sidebar of the top administrator, an administrator whose account has no limits. Everyone else is refused with "Only the top administrator can open the employee database".

## The columns

The first columns are the ones of the template: Employee Name, Established hourly rate, Admin Rate, Funeral Rate, Wedding and Quinceanera. After them come Section Leader (which also covers rehearsals), Cantor, Organ, Sunday Night Ensemble, Conductor Rate, Piano Rehearsal, Handbells, Children Choir, Voice Lesson, Voice Lesson Scholar (the last three paid by the hour) and Payment method. Rates paid by the hour carry “(hourly paid)” in their title.

**Established hourly rate** is calculated like in the template: the average of the rates above $0 in the columns marked for it, divided by 1.5. Those columns have a gold line under their title. In the Excel file it is a real formula.

## Edit the table

- Double-click a name to mark the row done; it turns green with a ✓. Double-click again to open it again. {{ui:Hide done}} hides the done rows (the number of done rows is shown next to it).
- Click a cell to type. Enter and the arrow keys move between cells like in Excel. Changes save by themselves ("Saved" next to the search box).
- Click a column title to rename it, choose its type (Rate, Number or Text), mark it {{ui:Hourly paid}}, include it in the established hourly rate, move it, add a column next to it or delete it.
- {{ui:+ Column}} adds a column at the right end. {{ui:+ Empty row}} adds a row, {{ui:+ Add person…}} adds someone with a pay method who is not in the table yet, with the rates the payroll knows.
- The × at the end of a row removes it.
- {{ui:↺ Rebuild}} replaces the whole table with the current payroll data. Your changes and added columns are lost.

## Download

{{ui:⬇ Download Excel}} saves "Music Employee Database <date>.xlsx" with the header row frozen, rates as dollar amounts and the hourly-rate formula.

The table does not change any rates in the payroll. Rates used on timesheets stay in the user form → Payment and in Settings → Payroll & Timesheets.
