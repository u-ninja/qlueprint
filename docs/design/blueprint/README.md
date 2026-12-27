# Solid and dashed: the design

**Status:** approved by the owner on 2026-12-27. It replaces Obsidian Flow and rolls out in steps (below), so parts of the app still look like the old design. `docs/design-system.md` describes what has shipped.

For the look (colours, radii, buttons, fields, forms) follow [Quiet](../quiet/README.md), which supersedes the styling here; the solid and dashed meaning stays.

Open `index.html` in a browser; it needs no server. All data in it is made up and nothing connects to a database.

## The idea

**Solid is real, dashed is proposed.** Drawings use line style to separate what exists from what is planned. QluePrint already holds edits back until you apply them, so the same line can say it everywhere:

| Drawn as | Means | Used on |
| --- | --- | --- |
| Solid edge | It's in the database (or saved to disk) | Cells, rows, tables, links, query files |
| Dashed amber edge | Proposed, nothing has run | Edited cells, new rows, new tables and links, unsaved query files |
| Struck through in amber | Will be removed | Rows and columns |

Applying a change draws its dashed line solid. That is the one special animation, it plays only on what was applied, and it's skipped with reduced motion. The words "not created", the Changes count and screen-reader labels say the same thing, so nothing depends on colour or line alone.

## What to try

1. **Table:** edit a cell (Enter or double-click), add or delete a row, then apply.
2. **Follow the key:** click any blue `order_id` or `product_id`. The row opens below, joined by a line shaped like the logo's tail. Keep clicking keys to build a trail; Escape steps back.
3. **Query:** run it, then save the file and watch its tab.
4. **Schema graph:** drag tables or move them with the arrow keys, then apply the new `refunds` table.
5. **Fonts**, top right: change the interface, table data and SQL fonts, or name one installed on your computer.
6. **Dark theme**, beside it.

## Layout

- The connection and database are chosen in the top bar, so tables are the first level of the explorer instead of about the sixth.
- The icon rail is gone. History, Local servers, Audit log and Settings are words at the foot of the explorer.
- A followed key opens under the grid, so the row it came from stays visible.

## Colour

| Name | Light | Dark | Use |
| --- | --- | --- | --- |
| Film | `#f2f5f6` | `#16181c` | Window, panels |
| Sheet | `#ffffff` | `#1c1f24` | Grid, editor, tables in the graph |
| Ink | `#14213d` | `#e9ebef` | Text |
| Blueprint | `#173f9e` | `#8fb3e8` | Main button, selection, keys |
| Pencil line | `#b8770a` | `#e3a22c` | Proposed changes only |
| Pencil text | `#835200` | `#f0be62` | Proposed values |
| Danger | `#b3261e` | `#ff9a8f` | Errors only |

Dark is graphite, not navy: blue appears only as the accent, selection, links and focus. Controls are 28 px high.

In SQL, keywords are blueprint blue, strings green, functions violet and numbers teal (`#0a6a78` light, `#5fd0dc` dark). Nothing in SQL is amber, because amber only means "not applied yet".

The plan's amber, `#e3a22c`, is too pale for a line on white, so light uses a darker one. Contrast measured in the browser: text pairs that were checked are at least 4.5:1, and the dashed line is at least 3.4:1 in both themes (3:1 is the minimum for a line).

## Type

- **Barlow Semi Condensed** (400, 500, 600) for the interface and the grid. Its digits have different widths by default (`1` is narrower than `0`), but it has a tabular set, so `font-variant-numeric: tabular-nums` must stay on globally.
- **JetBrains Mono** for SQL only.
- **People can change all three** in Settings: the interface font, the table data font (the same as the interface unless changed) and the SQL font. Each has a built-in list and "Another font…" for one installed on the computer; if it isn't found, the default is used and the setting says so.
- **Built-in fonts to choose from** in the prototype: Barlow Semi Condensed, Geist, Inter, IBM Plex Sans, Atkinson Hyperlegible Next, Source Sans 3 and Roboto Condensed; for SQL, JetBrains Mono, Fira Code and IBM Plex Mono. The owner picks which ones ship. All line up digits in columns with `tabular-nums`.
- All are under the SIL Open Font License; the files and licences are in `fonts/`.

## Mouse cursor

The cursor says what a click or drag will do. The plain arrow is only for places where nothing happens.

| Cursor | CSS | Where |
| --- | --- | --- |
| Hand | `pointer` | Buttons, tabs, menu items, options in lists, tree rows, keys that can be followed, switches |
| Text | `text` | Fields, the SQL editor, text that can be selected |
| Cell cross | `cell` | Cells in a table |
| Not allowed | `not-allowed` | Disabled controls, cells that can't be edited |
| Open hand, closed while dragging | `grab`, `grabbing` | Tables in the schema graph |
| Resize arrows | `col-resize`, `row-resize` | Column edges and panel dividers, kept for the whole drag |
| Cross | `crosshair` | The handle that fills cells |
| Arrow with a spinner | `progress` | While a query or change runs and the app still answers |

## Not covered yet

- Only the three screens above. Dialogs, settings, history, local servers and the welcome screen come during rollout.
- Command search, filters, sorting and the inspector are left out, not removed from the product.
- Wide tables, thousands of rows and speed: the line drawing has to be measured in the real, virtualised grid.
- No database users have tried it. Three to five should, before rollout.

## Decided on 2026-12-27

1. Solid and dashed is the centre of the design.
2. Barlow Semi Condensed is the default, table data included, and people can choose their own fonts.
3. **No production marking for now.** The heavy frame was tried and put aside, not rejected. It would also need a saved setting that says which connections are production.
4. The icon rail goes; its destinations become words at the foot of the explorer.

## Rollout

Each step can be released on its own.

1. Colours, type and font settings.
2. Explorer and window: connection and database at the top, tables first, no rail.
3. Grid and Changes: dashed edits, drawn solid when applied.
4. Schema graph and following keys.
5. Dialogs, settings and the remaining pages.

At each step check contrast, keyboard use, reduced motion, rows visible and speed against the version before.
