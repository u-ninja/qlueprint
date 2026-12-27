# QluePrint design system

The design is **Solid and dashed**: solid is in the database, dashed is not applied yet. It rolls out in steps ([design and rollout order](design/blueprint/README.md)), and this file describes what is in the app today: **step 1, colours, type, font settings and mouse cursors**. Dashed edges, the layout without the icon rail, and the new grid and graph are still to come. The sources of truth are `apps/desktop/src/index.css` (tokens), `apps/desktop/src/components/ui/` (components), `apps/desktop/src/lib/spring.tsx` (motion) and the prototype in `docs/design/blueprint`. The product spec's §4 sets the intent.

## Principles

- **Quiet chrome, rich content.** Backgrounds, borders and text are drafting-film grey in light and Prussian blue in dark. Colour appears where it means something: the primary action, a selection, a status, syntax.
- **One accent.** Blueprint blue marks the primary action, the current selection and focus. Status colours (success, danger, info) only carry meaning.
- **Amber means not applied yet**, and nothing else.
- **Dense, aligned, calm.** Small type, tight rows, everything on a 4 px rhythm, nothing that glows, pulses or bounces for decoration.
- **Both themes are first class.** Every token has a dark and a light value; dark is the default.
- **Keyboard and accessibility built in.** Visible focus rings, real labels, reduced motion honoured everywhere.

## Colour

The theme is set as `data-theme` on `<html>` (`light`, `dark`, or `system`, which follows the OS). Use the Tailwind names (`bg-surface`, `text-fg3`, `border-border-soft`…), never raw values.

### Surfaces

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--bg` | `#0b1c3a` | `#f2f5f6` | App background |
| `--chrome` | `#0b1c3a` | `#f2f5f6` | Top bar, rail |
| `--panel` | `#0b1c3a` | `#f2f5f6` | Sidebar, inspector |
| `--editor-bg` | `#0f2347` | `#ffffff` | SQL editor |
| `--surface` | `#0f2347` | `#ffffff` | Results, cards |
| `--elev` | `#0f2347` | `#ffffff` | Popovers, menus, dialogs |
| `--muted` | `#1a3058` | `#e8eef1` | Quiet fills, ghost-button hover |
| `--hover` | `rgb(143 179 232 / 0.09)` | `rgb(20 33 61 / 0.05)` | Row and item hover |
| `--header-bg` | `#0b1c3a` | `#f2f5f6` | Grid header |

### Lines

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--border` | `#46669c` | `#a3b2c3` | Strong dividers, menus |
| `--input` | `#5b7cb5` | `#7b8ba6` | Edges of fields and unchecked controls |
| `--border-soft` | `#223b67` | `#d5dee5` | Section dividers, bars |

### Text: four roles

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--fg` | `#e8eef8` | `#14213d` | Primary text |
| `--fg2` | `#b6c5de` | `#3f4c68` | Secondary text, values |
| `--fg3` | `#9eb0d0` | `#4f5b76` | Labels, icons, hints |
| `--fg4` | `#90a3c4` | `#59657f` | Counts, meta, placeholders, NULL |

### Accent

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--primary` | `#8fb3e8` | `#173f9e` | Primary button, selection, active tab |
| `--primary-fg` | `#0b1c3a` | `#ffffff` | Text on primary |
| `--primary-soft` | `#1d386a` | `#e3eaf8` | Selected row background |
| `--primary-text` | `#8fb3e8` | `#173f9e` | Accent used as text |
| `--focus` | `#8fb3e8` | `#173f9e` | Focus ring |
| `--sel` | `#1d386a` | `#e3eaf8` | Text and cell selection |

### Status

Danger and info also have a `-soft` background.

| Token | Dark | Light | Means |
| --- | --- | --- | --- |
| `--success` | `#8fd3a8` | `#23683f` | Connected, saved, OK |
| `--danger` | `#ff9a8f` | `#b3261e` | Errors, destructive actions |
| `--info` | `#7fd0e8` | `#0a6280` | Neutral notices, connecting, find matches |

### Proposed changes

Staged edits, new rows, and tables or columns not created yet. Deleted rows are struck through in `--pencil`.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--pencil` | `#e3a22c` | `#b8770a` | Lines and dots |
| `--pencil-text` | `#f0be62` | `#835200` | Proposed values |
| `--pencil-soft` | `rgb(227 162 44 / 0.1)` | `#fdf6e6` | The fill behind them |

### SQL syntax

| Token | Dark | Light |
| --- | --- | --- |
| `--syn-kw` keyword | `#8fb3e8` | `#173f9e` |
| `--syn-fn` function | `#d3a8ee` | `#6b2f8a` |
| `--syn-str` string | `#8fd3a8` | `#23683f` |
| `--syn-num` number | `#5fd0dc` | `#0a6a78` |
| `--syn-com` comment | `#90a3c4` | `#59657f` |

Monaco reads these through `src/lib/monaco.ts`.

## Typography

| Family | Font | Use |
| --- | --- | --- |
| `font-sans` | **Barlow Semi Condensed** | All interface text, counts and sizes included |
| `font-data` | The interface font | Grid cells, the value panel, cell editors |
| `font-mono` | **JetBrains Mono** | SQL, the WHERE bar, file paths and code |

People can change all three in Settings › Appearance: to a font included with the app or to any installed on their computer. If a chosen font is later removed, the default is used and the setting says so. The included fonts are listed in `src/lib/fonts.ts`, the only place to add or remove one; each loads only when it's used. Never assume a character width: the font may be proportional.

Sizes, smallest to largest, as used:

| Size | Use |
| --- | --- |
| 12 px (`text-xs`) | Meta and secondary UI: counts, column types, status bars, field hints |
| 13 px | The SQL editor |
| 14 px (`text-[14px]`, `text-sm`) | Everything else: tabs, tree rows, menus, grid cells, dialogs, forms |
| 16 px (`text-base`) | Dialog titles |

- Weights 400 and 500; 600 only for the product name and rare emphasis.
- Hierarchy comes from size and colour role, not weight.
- Sentence case everywhere. No uppercase tracked labels, no italics for emphasis.
- `tabular-nums` is on for the whole app, because Barlow's digits differ in width without it.
- Typography details: curly quotes and apostrophes (’ “ ”), a real ellipsis (…), middle dot (·) between inline items, no trailing periods on labels and buttons.

## Spacing and sizing

Everything sits on a 4 px grid (2 px nudges inside small controls).

| Element | Height | Notes |
| --- | --- | --- |
| Top bar | 44 px (`h-11`) | Logo, workspace switcher, Changes, theme switch |
| Tab strip | 36 px (`h-9`) | Query and table tabs |
| Panel header | 40 px (`h-10`) | Results / Messages / Plan, WHERE bar |
| Button, default | 32 px (`h-8`) | `sm` 28 px, `xs` 24 px, `lg` 36 px, icon 32 px |
| Tree row, menu item | 28–32 px (`h-7`, `h-8`) | Explorer, workspace menu |
| Grid row | 28 px | Results grid |

- Padding follows density: 12–14 px in bars and panels, 16 px in dialogs and popovers' content.
- Space inside a group is smaller than space between groups.

## Shape and depth

- `--radius` is 0.5 rem (8 px). Controls use `rounded-md`, popovers and dialogs `rounded-lg`/`rounded-xl`, status dots and toggles `rounded-full`.
- Nested radius: an inner radius is the outer minus the padding between them, never under 4 px.
- Depth comes from surface steps and hairline borders. `.surface-float` is only for floating layers (menus, popovers, dialogs): a soft blue-tinted shadow (`--shade`) plus a 1 px ring. Nothing glows.

## Iconography

- [Lucide](https://lucide.dev) only, 14 px (`size-3.5`) in rows and bars, 16 px (`size-4`) in larger buttons, default stroke.
- Icons take their text's colour role, usually `text-fg3`; they never get their own colours.
- Database engines use their own logos (`components/shell/engine-logos.tsx`).

## Motion

Physically based springs (`src/lib/spring.tsx`), chosen in View › Motion:

| Choice | Feel | Base spring (stiffness, damping) |
| --- | --- | --- |
| Spring (default) | Slight overshoot | k 340, c 24 |
| Subtle | Critically damped | k 520, c 46 |
| Off | No motion | — |

- `--spring-ease` is rewritten at runtime as a `linear()` curve traced from the chosen spring, so CSS transitions follow it too.
- Off, or the OS asking for reduced motion, sets `data-motion="off"`; the `motion-reduce:` variant then stops animations.
- Animate only colour, opacity and transform, named explicitly (`transition-colors`, `transition-[transform,opacity]`). Never `transition-all`, never animate layout.
- Hover is a quick colour or surface change; a press is a tiny scale-down (`active:scale-97`); menus fade and rise a few pixels.

## Mouse cursor

The cursor says what a click or drag will do; the table is in [the design](design/blueprint/README.md#mouse-cursor). The rules are in `index.css`, so components don't set their own. While something is dragged, `src/lib/drag-cursor.ts` holds its cursor on `<html>`. Don't do that with `html:has(…) *`: measured in the app, it nearly halved the grid's scrolling speed.

## Components

Built on shadcn/ui and Radix, restyled with the tokens above (`src/components/ui/`):

`AlertDialog` · `Button` (default, outline, secondary, ghost, destructive, link) · `Calendar` · `ContextMenu` (with submenus and a destructive item) · `Dialog` · `Input` · `Kbd` · `Label` · `Menubar` · `Popover` · `Resizable` · `Select` · `Separator` · `Switch` · `Tabs` (line variant) · `Spinner` and `Skeleton` (`loading.tsx`).

## Patterns

- **Status dot** (`StatusDot`): 6 px — success when open, info when connecting, danger when failed, `fg4` when closed. On a connection it sits on the engine logo's corner.
- **Spinner**: a 12-spoke, macOS-style activity indicator in the text colour, for work in progress (connecting).
- **Skeletons**: placeholder bars the shape of the coming content (schemas, a table's first rows), with a gentle pulse that stops under reduced motion.
- **Focus**: `focus-visible:ring-2 ring-ring/70` on every control.
- **Selection**: `bg-primary-soft` with `text-primary-text` (the inspected table, the selected cell).
- **Counts and meta**: quiet `text-fg4`, never pills.
- **Keyboard shortcuts**: `Kbd` keycaps.
- **Destructive actions**: confirmed in an `AlertDialog` that says exactly what happens and what isn't touched.
- **Empty states**: one line saying what goes here and the shortcut to start.

## Brand

The QluePrint logo, icon, colours and wordmark are in [docs/brand](brand/README.md). The blueprint blue `#173f9e` is also the interface's accent (`--primary`) in the light theme.
