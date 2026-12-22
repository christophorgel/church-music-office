# Design system (OLQA)

This file records the design system the OLQA app already has, read from the CSS on 2026-10-15
(checkout `3a51ad79`). It describes what exists, names the gaps, and is the reference new UI is
checked against. OLQA split from church-app on 2026-09-21; where the two differ, this file
describes OLQA. Update it in the same change as any change to tokens or shared components.

## Product context

- **Who uses it:** the music office at Our Lady Queen of Angels (director, assistant, office and
  bulletin staff) at a desk or on an iPad, and choir members, who reach the phone app or the
  token-protected practice page from a link in their choir email.
- **Mode:** an operating tool. People come to finish a task: plan a service, find a score, file a
  check request. Density and scanability matter more than expression.
- **Origin of the look:** the tokens mirror the iPad app's theme (`styles/theme.css:2`), which is
  why the palette and radii follow iOS grouped-list conventions.

## Where the styles live

| File | Role |
|---|---|
| `styles/main.css` | Base elements, buttons, alerts, older components, and a legacy token set (spacing, radii, shadows, transitions). Loaded first. |
| `styles/theme.css` | Design tokens. All hex values belong here. Loaded after `main.css`, so its `:root` wins. |
| `<style id="brand-color">` | Inline in `index.php:82`, right after `theme.css`. Present only when `APP_BRAND_COLOR` is set (it is for OLQA). Overrides the brand ramp. |
| `styles/components.css` | Shared `ip-` components (cards, summary tiles, pills, tables), modal geometry. |
| `styles/shell.css` | Sidebar, top bar, login and loading screens, logo tiles, the 860px breakpoint. Also forces `.btn-primary` and input focus onto the brand color with `!important`. |
| `styles/ui-zoom.css` | The desktop zoom (see "Scale"). Loaded only when the zoom is on. |
| `styles/module-layout.css` | Page frame shared by the tab modules: `.toolbar-card`, `.filter-btn`, `.subnav`, `.data-table`. |
| `modules/<Dir>/<Key>.css` | One per tab, appended by `loadTab` (`src/app.js:659`) and removed on the next tab switch. Loads last. |
| `src/core/ModalLayoutRenderer.css` | Service and archive dialogs built from layout JSON. |
| `mobile/style.css` | The phone app. Own palette (see "Phone app"). |
| `practice/practice.css` | The public practice page. Own palette and brand handling (see "Practice page"). |

## Color

### Brand

One brand color per instance. `theme.css:35` ships St. Ignatius gold as the default. OLQA sets
`APP_BRAND_COLOR=#303D7A` in its `.env`, and `index.php:40-64` derives the whole ramp from that one
color in HSL (same hue; lightness scaled for the dark steps, fixed lightness and capped saturation
for the light steps) and prints it as an inline `:root`. The token names still say "gold". Never
hard-code a brand hex. Use the tokens.

| Token | Gold default | OLQA value | Use |
|---|---|---|---|
| `--brand-gold` | `#CC9500` | `#303D7A` | Primary buttons, active nav label, logo tile, progress fill |
| `--brand-rgb` | `204 149 0` | `48 61 122` | Space-separated, for `rgb(var(--brand-rgb) / a)` |
| `--brand-gold-86`, `-18`, `-12` | 86%, 18%, 12% of the brand | same | Hover on solid buttons; pills, focus glow; soft chips |
| `--brand-darker` | `#B88600` | `#273264` | Hover on solid brand buttons |
| `--brand-dark` | `#A88A1F` | `#2B376E` | Brand-colored text, hover on light ground |
| `--brand-deep` | `#7A5C00` | `#222B55` | Dark text on cream |
| `--brand-mid`, `-mid2`, `-mid3` | `#E0B53D`, `#E2C76A`, `#E6C869` | `#485CB7`, `#7483C8`, `#8390CE` | Gradients, light accents |
| `--brand-line` | `#F0E2B8` | `#C8CEE9` | Soft borders |
| `--brand-soft`, `-cream`, `-softer` | `#FBF3DC`, `#FDF6E3`, `#FDF9EE` | `#E2E5F3`, `#E9EBF6`, `#F0F2F9` | Tinted surfaces |

`index.php:72` also sets `<meta name="theme-color">` to the brand hex. Not part of the brand ramp:
warning amber, the liturgical gold (`--lit-gold` stays `#CC9500` at OLQA), and choir colors (data;
`modules/Choir/Choir.js` defaults a new choir to `#CC9500`).

**Logo.** `APP_LOGO=/assets/icon-192.png ` appears in three tiles: sidebar `.brand-logo` 38px,
loading `.loading-logo` 88px, login `.login-logo` 96px (`styles/shell.css`). By default the tiles
are filled with `--brand-gold`. OLQA sets `APP_LOGO_PLAIN=1`, which puts `class="logo-plain"` on
`<html>`; the tiles turn white and the image grows to almost fill them (`styles/shell.css:359-366`).
Beside the sidebar logo, `APP_BRAND_NAME=OLQA` is the short name (`.brand-name`, 17px/700, navy).

### Neutrals and text

| Token | Value | Use |
|---|---|---|
| `--page-bg` | `#F2F2F7` | Page background |
| `--card-bg` | `#FFFFFF` | Cards, top bar, sidebar |
| `--nested-bg` | `#F7F7FA` | Nested rows, table headers |
| `--hairline` | `rgba(0,0,0,.08)` | Dividers and borders |
| `--navy` | `#1E3A5F` | Headings, amounts, card titles, top bar title. Not brand-derived, so at OLQA it sits next to the brand navy `#303D7A`. |
| `--color-text` | `#1E293B` | Body text |
| `--slate` / `--color-text-secondary` | `#475569` | Secondary text, date labels |
| `--color-text-muted` | `#94A3B8` | Muted text and nav group labels. About 2.6:1 on white. Labels and hints only. |

### Meaning

| Token | Value | Means |
|---|---|---|
| `--blue` | `#2563EB` | Service, approved, info |
| `--green` | `#059669` | Positive balance, income, rehearsal, success |
| `--red` | `#DC2626` | Negative, error |
| `--amber` | `#D97706` | Spent, outstanding, warning (`--amber-text` `#92400E` on amber pills) |
| `--purple` | `#7C3AED` | Cantor |

Each has a tinted `-bg` companion. Components apply them through `tint-*` modifiers
(`styles/components.css:1-8`): `.tint-blue`, `-green`, `-amber`, `-purple`, `-slate`, `-red`, and
on pills also `.tint-gold` (which follows the brand, so it is blue at OLQA). Liturgical colors have
their own set (`--lit-green`, `--lit-white`, `--lit-violet`, `--lit-red`, `--lit-rose`, `--lit-gold`)
with a matching `-on` text color, shown as a 6px stripe (`--lit-stripe-w`).

**Dark mode:** none in the app. The block at `styles/main.css:1728` is titled "DARK MODE" but holds
light values, and `theme.css:131-135` neutralizes it. Only the practice page follows
`prefers-color-scheme`.

## Typography

- **Typeface:** the system UI stack (`--font-ui`). `theme.css` declares `Adobe Caslon Pro` (italic
  verse text) and `Liturgy` (℟ ℣) for the verse editor; `index.php` loads `Noto Music` from Google
  Fonts for the warm-up note editor. `modules/Todo/Todo.css` imports `Cormorant Garamond` for its
  card titles.
- **Scale:**

| Token | Size / weight | Use |
|---|---|---|
| `--fs-title` | 20px / 700 | Top bar title, `.ip-page-title` |
| `--fs-headline` | 17px / 600 | Card titles, amounts, `.ip-summary-value` (700) |
| `--fs-subheadline` | 15px / 400 | Normal text, nav items (500) |
| `--fs-caption` | 12px / 400 | Labels, dates, pills (600) |
| `--fs-caption2` | 11px / 600 | Column heads and summary labels, uppercase |

- Buttons use `0.95rem` at weight 600 (`.btn-sm` `0.85rem`). Amounts use
  `font-variant-numeric: tabular-nums` (`.ip-num`, `.ip-summary-value`, `.data-table` money cells).

## Scale

On desktop with a mouse (`min-width: 1025px` and `hover: hover` and `pointer: fine`) the whole
interface is zoomed to 85% (`styles/ui-zoom.css`, `APP_UI_ZOOM=0.85`, default for all instances
since 2026-09-21; `index.php:36`). Consequences for new UI:

- Normal 15px text renders at about 12.75px, captions at about 10px.
- `100vh` is unreliable under the zoom. `index.php` measures it on load and sets `--vhfix`; multiply
  full heights by it as `ui-zoom.css` and `CheckRequests.css` (`.crq-layout`) do.
- Code that mixes `getBoundingClientRect()` with layout pixels must divide by the zoom
  (`measureScroll()` in `modules/Archive/Archive.js`).
- iPad and phones are not zoomed, so touch targets keep their size.

## Space, shape, depth, motion

| Kind | Tokens |
|---|---|
| Spacing | `--space-xs` 4, `--space-sm` 8, `--space-md` 16, `--space-lg` 24, `--space-xl` 32, `--space-2xl` 48 (`main.css:50`). Content padding `--pad-content` 16, row gap `--gap-row` 10, grid gap `--gap-grid` 12. |
| Radius | Cards `--radius-card` 12, nested `--radius-nested` 10, chips `--radius-chip` 8, pills `--radius-pill`, logo tile `--radius-logo` 9. Legacy: `--radius-sm` 6, `--radius-md` 10, `--radius-lg` 12 (14 in `main.css`, overridden in `theme.css:138`), `--radius-xl` 20. |
| Shadow | `--shadow-sm` for cards, `--shadow-md` and `--shadow-lg` for floating surfaces, `--shadow-xl` for dialogs. The shell is flat: hairlines, no shadows. |
| Motion | `--transition-fast` 150ms, `--transition-normal` 250ms, `--transition-slow` 400ms, all `ease`. Hover, sidebar width, accordion chevrons. |

## Layout

```
┌──────────┬──────────────────────────────────────────────┐
│ OLQA     │ Top bar: toggle · "Our Lady Queen of Angels   │  58px, sticky, z-index 80
│ sidebar  │          · Tab" · bell · online · Sign Out    │
│ 248px    ├──────────────────────────────────────────────┤
│ sticky   │ Tab content (.module-container, max 1600px)   │
│ z 90     │ Footer                                        │
└──────────┴──────────────────────────────────────────────┘
```

- **Sidebar:** 248px, white, hairline on the right. Logo tile and short name on top, then the
  navigation in `NAV_GROUPS` (`src/app.js:215`): Dashboard without heading, Liturgy, Planning, More.
  The active item is a gray pill with the label in `--brand-gold`. The toggle collapses it to a
  64px icon rail (remembered in `localStorage`); a tab with `collapseNav` (Absences) collapses it
  while open. JS writes the real width to `--sidebar-w`, which dialogs use to center on the
  content area. Below 860px it starts as the rail and the toggle expands it to 220px.
- **Top bar:** `.app-header.app-topbar`, 58px minimum, white with a bottom hairline. The title is
  set by `setTopbarTitle()` (`src/app.js:263`) as "Church name · Tab". Module title rows are hidden
  in exchange (`#tab-content .module-header` in `styles/components.css:509`, more in
  `module-layout.css`). `.header-actions` holds the notification bell, the online-users badge and
  Sign Out.
- **Module page:** no own margin or title. A `.toolbar-card` first, optional filter row
  (`.filter-btn`, `.subnav`/`.subtab`), then `.ip-summary-grid` tiles, cards or a `.data-table`
  (`styles/module-layout.css`).
- **Module CSS convention:** newer module stylesheets scope every rule with
  `:where(#<name>-module, .<prefix>-modal)` so specificity stays at the class level, and give their
  own classes a short prefix: `rec-` (Concerts → Our series), `con-` (Concerts → Rentals), `pat-` (Patrons), `sch-`
  (Scholars), `ct-` (Choir Traditions), `aud-` (Auditions), `ts-` (Timesheets), `td-` (To-Do).
  Dialogs hang on `<body>`, so they carry the `-modal` class. They reuse `.ip-pill`,
  `.ip-summary-*`, `.toolbar-card` and `.btn` instead of rebuilding them. Older modules (Check
  Requests, Prayers, Settings) scope with a plain `#id`.
- **Two kinds of tab:**
  - Page-scrolling tabs (all current tabs): the page scrolls; Archive pins its toolbar under the
    top bar by measuring it (`updateStickyOffset()` in `modules/Archive/Archive.js`).
  - Fill-height tabs: `.module-fills` (`styles/shell.css:247`) fixes the main column at viewport
    height, set for a tab with `ownSidebar` (`src/app.js:595`). No entry in `TABS` sets that flag,
    so the layout is dormant.
- **Breakpoints:** the shell has one, at 860px. Components add their own: summary grid 4 → 2
  columns at 720px, modal padding at 767/768px, layout dialogs at 640 and 600px. Phones are
  redirected to `/mobile/` (`index.php:9-19`).

## Components

- **Buttons** (`styles/main.css:243`): `.btn` with `.btn-primary`, `.btn-secondary`, `.btn-ghost`,
  `.btn-danger`, `.btn-success`; sizes `.btn-sm`, `.btn-lg`; `.btn-icon`, `.btn-block`.
  `main.css` draws `.btn-primary` as a navy gradient, but `styles/shell.css:369` overrides it to
  flat `--brand-gold` with `!important`, so primary is OLQA blue. `components.css` has a parallel
  `.ip-btn-primary` / `.ip-btn-secondary`.
- **Pills and tiles** (`styles/components.css:94`, `:32`): `.ip-pill.tint-*` for status;
  `.ip-summary-card` with `.ip-icon-chip.tint-*`, uppercase label and value; `.filled` makes a
  solid headline tile with white text. Also `.ip-card`, `.ip-table`, `.ip-accordion`, `.ip-progress`.
- **Alerts:** `.alert-error`, `.alert-success`, `.alert-warning`, `.alert-info`, 4px left border.
- **Focus:** inputs drop the outline for a 4px `--brand-gold-18` glow and a brand border
  (`styles/shell.css:381`).
- **Top bar popover:** the notification list (`.reminders-dropdown`, `styles/main.css:1770`) is
  320px wide, floats under the bell, 8px radius, z-index 100. Unread bell in brand color.
- **Dialogs:** opened through the modal manager. `.mm-modal` and any `dialog.modal-active` share
  one geometry: 4vh from the top, centered over the content area via `--sidebar-w`, max 92vh,
  `--radius-card`, `--shadow-xl`, no transform (`styles/components.css:331`, `:365`). Header and
  footer stay put, the body scrolls. Service and archive dialogs (`.dynamic-layout-dialog`, up to
  1100px, on `--page-bg`) have a `.modal-hd` header with date and time on the left and
  `.header-actions-right` (action buttons, then the close button) on the right
  (`src/core/ModalLayoutRenderer.js:1371`).
- **Icons:** inline line SVGs at 18 to 20px with `stroke="currentColor"` in the shell. Emoji are the
  tab icons (`TABS` in `src/app.js`) and appear on some buttons.

## Practice page

`/practice/` is a public page for choir members, opened with a personal token link, no login,
phone first. It does not load the app's stylesheets. `practice/practice.css` defines its own
palette (`--gold`, `--gold-dark`, `--navy`, `--ink`, `--bg` `#faf8f4`, `--card`, `--line`), serif
headings (Georgia) and 14px cards. `ppBrand()` (`practice/index.php:34`) reads the same
`APP_BRAND_COLOR` and `APP_LOGO` but derives colors differently: `--gold`, `--gold-dark` and
`--navy` all become `#303D7A`, `--brand-soft` is a 90% mix with white, and `--brand-rgb` is
comma-separated (`48,61,122`). It is the only surface with dark mode: `prefers-color-scheme: dark`
swaps the neutrals and lightens the brand.

## Phone app

`/mobile/` is a separate app for choir members with two bottom tabs (Dashboard, Services) and its
own palette: navy and blue (`--primary: #1e3a8a`, `--accent: #1e40af`), `--bg` `#f4f6f9`, a 56px
header (`--hdr-h`), safe-area insets, `theme-color` `#1e40af`. It ignores the brand tokens. At OLQA
the blues are closer to the brand than at St. Ignatius, but they are not the same color.

## iPad app (OLQA Scores)

`~/Projekte/StIgnatiusScores/.../Theme.swift` (separate repo, not deployed with the web app) uses the
web values: `Theme.brand` is `#303D7A` in light mode and `#7483C8` (`--brand-mid2`) in dark mode,
`brandSoft` is `#E2E5F3` (`--brand-soft`), the liturgical colors match the `--lit-*` tokens, and
`liturgicalGold` stays `#CC9500`. The values are copied by hand, not shared.

## Print

No print stylesheet for the shell. One rule hides the footer (`styles/shell.css:242`); labels and
PDFs (jsPDF) bring their own output.

## Known gaps

These are observations, not decisions. Each needs its own change.

1. **Keyboard focus is mostly invisible.** Inputs get a glow, but the shared styles have no
   `:focus-visible` rule for buttons, nav items or links. About a dozen module stylesheets and
   `ModalLayoutRenderer.css` add their own, and they do not match.
2. **No reduced-motion handling.** Nothing responds to `prefers-reduced-motion`.
3. **Two token layers.** `main.css` still defines spacing, radius, shadow and transition tokens and
   a second `:root` mislabeled "DARK MODE"; `theme.css` remaps the older `--color-*` names. New code
   should prefer the `theme.css` names.
4. **Brand names say "gold".** At OLQA `--brand-gold` is blue. The names mislead in reviews.
5. **Two navies.** `--navy` `#1E3A5F` (headings) is fixed while the OLQA brand is `#303D7A`; they
   sit side by side in the top bar and sidebar.
6. **Gold leaks through.** `modules/Choir/PracticePage.js` hard-codes a gold focus ring
   (`rgba(204,149,0,.15)`), `Todo.css` defines its own gold `--td-gold` `#9A7631`, and
   `!important` overrides in `shell.css` exist only to defeat older navy rules.
7. **Hard-coded colors remain** in older components, e.g. the notification list's literal grays
   (`styles/main.css:1777`) and many hex values in Archive, Choir and Services CSS.
8. **Small effective text.** With the zoom, body text is under 13px and captions about 10px.
9. **Three palettes for one parish.** The app, the phone app and the practice page each define
   their own colors and derive (or ignore) the brand differently; only the practice page has dark
   mode.
10. **Emoji as icons** render differently per platform and are not announced consistently by
    screen readers.
11. **Empty and loading states are not standardized.** Modules write their own (`.rec-empty`,
    `.con-empty`, `.td-empty`, …).
