# QluePrint design system

The look is **Quiet** ([design/quiet](design/quiet/README.md): rules, colours, radii and two mock-ups). The idea underneath is **Solid and dashed** ([design/blueprint](design/blueprint/README.md)): solid is in the database, dashed is not applied yet; its dashed edges and new grid and graph are still to come. Quiet's foundation (tokens, components, forms) is in; applying it to the window, dialogs, settings and history is in progress. The sources of truth are `apps/desktop/src/index.css` (tokens), `apps/desktop/src/components/ui/` (components) and `apps/desktop/src/lib/spring.tsx` (motion).

## Principles

- **Structure by tone, not lines.** One grey shell, the work on one sheet. Lines only between table rows, between group rows and beside a side panel: a line everywhere says nothing.
- **One solid blue button per area.** Every other command is plain text or an icon, with no fill or border until pointed at, so the next step is obvious.
- **A grey shape holds a value.** Fields and lists are grey and borderless; a button at rest is never grey, so the two can't be confused.
- **Amber means not applied yet**, and nothing else. Status colours only carry meaning.
- **Shadows only on what floats.** Nothing glows, pulses or bounces for decoration.
- **Both themes are first class.** Dark is the default.

## Colour

The theme is `data-theme` on `<html>` (`light`, `dark`, or `system`). Use the Tailwind names (`bg-sheet`, `text-fg3`, `border-line`…), never raw values.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--shell` | `#111316` | `#eceef1` | Window ground: top bar, side panels, status bar |
| `--sheet` | `#1a1c20` | `#ffffff` | The work: editor, grid, pages |
| `--elev` | `#24272c` | `#ffffff` | Menus, popovers, dialogs |
| `--well` | `#131518` | `#ffffff` | The field being typed in |
| `--fill` | white 6.5% | ink 6% | Fields, groups, hover |
| `--fill-strong` | white 12% | ink 11% | Pointed-at field, pressed, scrollbar |
| `--line` | white 7% | ink 8% | The few separators |
| `--edge-control` | white 42% | ink 55% | Unchecked controls; stronger outlines (3:1) |
| `--fg` | `#e9ebee` | `#181d29` | Primary text |
| `--fg2` | `#b3b8c1` | `#4b5363` | Labels, plain buttons |
| `--fg3` | `#999fac` | `#586070` | Hints, meta, placeholders, NULL |
| `--primary` | `#3a68cc` | `#173f9e` | The main button, checked controls (white text) |
| `--primary-text` | `#9dbcf0` | `#173f9e` | Links, focus, keys |
| `--primary-soft` | `#26324a` | `#e6ecf9` | Selection |
| `--success` | `#8fd3a8` | `#23683f` | Connected, saved |
| `--danger` | `#ff9a8f` | `#b3261e` | Errors, destructive text (`--danger-soft` behind) |
| `--danger-solid` | `#c9372c` | `#b3261e` | Only the final confirm |
| `--info` | `#7fd0e8` | `#0a6280` | Notices, connecting, find matches |
| `--pencil` | `#e3a22c` | `#b8770a` | Proposed: lines and dots |
| `--pencil-text` | `#f0be62` | `#7d4e00` | Proposed values |
| `--pencil-soft` | `#2f2819` | `#fdf5e4` | The fill behind them |

SQL syntax (`--syn-kw/fn/str/num/com`) follows the same themes; Monaco reads the tokens through `src/lib/monaco.ts`. `--accent` is shadcn's name for the hover fill, not the design's accent.

**Stronger outlines** (`useUi` `strongOutlines`, off by default; also on under `prefers-contrast: more`) sets `data-outlines` on `<html>`, which gives `--edge` a colour: fields, groups, plain buttons and floating surfaces then have edges of at least 3:1. A new grey surface should draw `inset 0 0 0 1px var(--edge)` (`inset-ring-1 inset-ring-edge`).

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

**One control height: 28 px** (`--control`, used as `h-(--control)` / `size-(--control)`): buttons, fields, selects and their search box, date fields, segmented tabs, list and menu rows, toolbar and top-bar controls, calendar days. A new control uses it; don’t set another height.

| Element | Height | Notes |
| --- | --- | --- |
| Control | 28 px | `Button` has two sizes: `default` and `icon` (square) |
| Button inside a row or field | 24 px (`size-6`) | More, close a tab, clear a field. Never smaller (WCAG 2.5.8) |
| Top bar | 44 px (`h-11`) | Logo, sidebar button, workspace, connection, database, search, Changes, theme switch |
| Tab strip | 36 px (`h-9`) | Query and table tabs |
| Panel header | 40 px (`h-10`) | Results / Messages / Plan, WHERE bar |
| Grid row | 28 px | Results grid |

Two-line rows, engine cards and structural bars keep their own heights; the controls in them are 28 px, centred. Text in controls is 14 px; button icons are 16 px (14 px in dense rows and bars). The `cn` merge doesn’t know a custom spacing name, so the token is written `h-(--control)`, which it does merge.

- Padding follows density: 12–14 px in bars and panels, 20 px in dialogs.
- Space inside a group is smaller than space between groups.

## Shape and depth

- Radii: small parts 6 px (`rounded-sm`), controls 9 (`rounded-md`), groups, menus and popovers 12 (`rounded-lg`), the sheet 14 (`rounded-sheet`), dialogs 18 (`rounded-xl`). Always a token: only tokens scale with the corner shape.
- **Continuous corners.** Where the web view supports `corner-shape` (Chromium: Windows), corners are `superellipse(1.7)` and the radius tokens are multiplied by 1.528 (`--smooth`), as Apple's corner does. Elsewhere (WebKit: macOS, Linux) corners are circular at the smaller radius. `rounded-full`, React Flow handles and Monaco stay `round`.
- Controls are flat. Shadows are only on `.surface-float` (menus, popovers, lists, dialogs, palette).

## Nothing drawn by the OS

- **Scrollbars**: a thin rounded thumb (`--fill-strong`, `--fg3` while dragged) on a transparent track, 10 px to grab; Monaco’s match. Set with `::-webkit-scrollbar`; don’t add `scrollbar-width` or `scrollbar-color`, which turn those rules off in Chromium.
- **Fields**: no number spin buttons (arrow keys step), no picker icon on time fields, our own cross in search fields. Use `DatePicker`, never `<input type="date">`; `Select` or `SearchSelect`, never `<select>`; `Checkbox`, never `<input type="checkbox">`.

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
- Hover is a quick colour or surface change; a press is a stronger tone (only the Changes button also scales down, `active:scale-97`); menus fade and rise a few pixels.

## Mouse cursor

The cursor says what a click or drag will do; the table is in [the design](design/blueprint/README.md#mouse-cursor). The rules are in `index.css`, so components don't set their own. While something is dragged, `src/lib/drag-cursor.ts` holds its cursor on `<html>`. Don't do that with `html:has(…) *`: measured in the app, it nearly halved the grid's scrolling speed.

## Components

Built on shadcn/ui and Radix, restyled with the tokens (`src/components/ui/`):

`AlertDialog` · `Button` · `Calendar` · `Checkbox` · `ContextMenu` · `DatePicker` · `Dialog` · `Group` · `Input` · `Kbd` · `Label` · `Menubar` · `Popover` · `Resizable` · `SearchSelect` · `Select` · `Separator` · `Switch` · `Tabs` · `Spinner` and `Skeleton` (`loading.tsx`).

- **Button** variants: `default` (the one solid button), `ghost` (everything else, icons included), `destructive` (red text), `destructive-solid` (the final confirm only), `link`.
- **Fields** share the `field-box` class: grey, fill on hover, sheet colour with an accent edge and soft ring when focused, red edge when `aria-invalid`, bare inside a group.
- **Tabs**: a soft fill slides to the active tab; no underline or ticks.

### Forms

Forms are grouped rows (`group.tsx`): label left, value right, rows at least 36 px.

```tsx
<Group heading="Server">
    <GroupRow label="Host" error={errors.host}>
        <Input value={host} onChange={…} />
        <GroupInline label="Port">
            <Input value={port} onChange={…} />
        </GroupInline>
    </GroupRow>
    <GroupRow wide label="Encrypt" hint="On for Azure SQL">
        <Switch checked={encrypt} onCheckedChange={…} />
    </GroupRow>
    <GroupCheck checked={all} onCheckedChange={…}>Show all databases</GroupCheck>
</Group>
```

- A row gives its control the `id`, `aria-describedby` and `aria-invalid` (`lib/row-control.ts`; `Input`, `SelectTrigger`, `SearchSelect` and `Switch` read it). One control per row or `GroupInline`; anything else needs its own `id`.
- Errors stay with their field, under the value. Don't let a message appearing on blur move the footer button before the click lands.
- Add a heading only when a form has more than one group.

## Patterns

- **Status dot** (`StatusDot`): 6 px — success when open, info when connecting, danger when failed, `fg4` when closed. On a connection it sits on the engine logo's corner.
- **Spinner**: a 12-spoke, macOS-style activity indicator in the text colour, for work in progress (connecting).
- **Skeletons**: placeholder bars the shape of the coming content (schemas, a table's first rows), with a gentle pulse that stops under reduced motion.
- **Focus**: a 2 px outline on buttons, the field ring on fields, `ring-ring/70` elsewhere.
- **Selection**: `bg-primary-soft` with `text-primary-text` (the inspected table, the selected cell).
- **Counts and meta**: quiet `text-fg4`, never pills.
- **Keyboard shortcuts**: `Kbd` keycaps.
- **Destructive actions**: confirmed in an `AlertDialog` that says exactly what happens and what isn't touched.
- **Empty states**: one line saying what goes here and the shortcut to start.

## Brand

The QluePrint logo, icon, colours and wordmark are in [docs/brand](brand/README.md). The blueprint blue `#173f9e` is also the interface's accent (`--primary`) in the light theme.
