---
title: Define the kinds of services and rehearsals
summary: Settings → Service Types: each kind of service or rehearsal, its icon, category, the form that opens for it, default cantor and organist, the columns Services shows, and license reporting.
audience: [admin]
order: 100
contexts: [Settings/servicetypes]
related: [Settings, Services, Settings/servicetemplates, Settings/modalbuilder, dialog:service, Insights]
---

{{ui:Service Types}} lists the kinds of services and rehearsals: Sunday Mass, choir rehearsal, funeral, wedding, Vespers and so on. The type decides which form opens when a service is clicked in Services and which columns Services shows for it. Each type has a name, a short name, an icon, a category (Service, Rehearsal or Special), a {{ui:Form}}, a {{ui:Default cantor}} and {{ui:Default organist}}, its {{ui:Features}}, and whether its music goes into license reports. Types the app itself relies on carry a lock and cannot be deleted.

<!-- more -->

## Who sees it

Everyone who can open Settings sees the list; adding, editing and deleting need the Admin right ("Not allowed." otherwise).

## The list

The table shows the icon, {{ui:Name}} with the type's number and its form ("#1 · Form: mass"), {{ui:Short Name}}, {{ui:Category}}, {{ui:Features}} as pills, and under {{ui:Services}} how many services use the type, with the number of recurring services below it. {{ui:Search}} filters by name, short name, form, category or number; the line under the table counts "12 service types".

A pill "Not reported" marks a type whose services are left out of license reports; "Livestreamed" one whose services count as livestreamed unless set otherwise.

The current types of this church:

{{list:service-types}}

## Add or edit a type

1. Choose {{ui:Add Service Type}}, or the pencil ({{ui:Edit}}) on a row.
2. Fill in {{ui:Name *}} (required: "Name is required"), the {{ui:Short name}} for compact views such as the iPad app, an {{ui:Icon}} (one emoji or symbol for lists and calendars) and the {{ui:Category}}: {{ui:Service}}, {{ui:Rehearsal}} or {{ui:Special}}.
3. Choose the {{ui:Form}} that opens when a service of this type is clicked. The list holds the service layouts of the app; {{ui:— None —}} means the type has no form of its own. See [Add a service](/help/services/add) and, to change a form, [Modal Builder](/help/settings/modal-builder).
4. Pick a {{ui:Default cantor}} and {{ui:Default organist}}; they are filled in when a new service of this type is created.
5. Tick the {{ui:Features}} Services should show for this type: {{ui:Cantor}} (the cantor assignment column), {{ui:Liturgical color}} (the color dot), {{ui:Music sent}} (clicking an empty status sets "Music sent") and {{ui:Absences}} (the absence tracking column).
6. Under {{ui:License reporting}}: {{ui:Include in license reports}} lists the music of these services in Insights → Licensing (a new type of the category Rehearsal starts unticked), and {{ui:Livestreamed by default}} is for reporting only and can be changed per service.
7. Choose {{ui:Create}} or {{ui:Save}}.

## Types the app relies on

Some types are used in the app's own logic and show a lock: the regular Mass (plan generator, cantor availability and suggestions, AI music suggestions), the choir and section leader rehearsals (rehearsal autofill and budget planning), funeral (parish calendar import and funeral contact notification), wedding and quinceañera (wedding portal, parish calendar import, the unpaid marker in Services), concert (Services list and choir schedule export), School Mass (its permissions, plan generator and repertoire statistics) and Stations of the Cross (the plan generator skips it on Good Friday). You can rename them, but not delete them.

## Delete a type

The trash can is enabled only for a type that no service and no recurring service uses; otherwise its tooltip says, for example, "Used by 48 services and 2 recurring services". Deleting asks "Delete the service type "…"?" and confirms with "Service type deleted".
