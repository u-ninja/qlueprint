# Quiet: how the app looks

**Status:** approved by the owner on 2026-12-27. It sets the look of the window, controls and forms. The idea of [Solid and dashed](../blueprint/README.md) stays: dashed amber still means "not applied yet". Where the two differ on look (colours, borders, buttons, fields), this one wins.

Open `window.html` (table, query, menu) and `inputs.html` (forms, settings, filters, errors) in a browser. All data is made up. The connection dialog in `window.html` still shows older fields: `inputs.html` is right.

## Rules

1. **Structure is felt, not seen.** The window is one soft grey shell; the work sits on one sheet with rounded corners. Areas are told apart by tone and space, not lines. The only lines left are thin ones between table rows, between rows in a group, and beside a side panel.
2. **One main button per area**, solid blue. Every other button is plain text (or an icon) with no fill or border until it is pointed at.
3. **A grey shape holds a value.** Fields, lists, dates and searches are grey with no border; buttons at rest never are. The field being typed in turns to the sheet colour with a blue ring.
4. **Forms are grouped rows.** Label on the left, value on the right, related rows in one grey panel, a small heading when there is more than one panel. Fields are 28 px in a row of at least 36 px. Short pairs (host and port) share a row.
5. **Errors stay with the field.** The row turns light red and says what to do, under the value. Leaving a field to press a button must not move that button before the click lands.
6. **Shadows only on what floats** (dialogs, menus, open lists), never on buttons, fields or cards.
7. **Few icons, one per meaning.** Menus, tabs and buttons that say what they do have none. Icons stay where they are the label (close, refresh), tell kinds apart in the explorer (table, view, function) or mark a place at its foot. All come from `src/lib/icons.ts`: 16 px, or 14 px inside grid rows and headers, line weight 1.5. The sidebar's eight are our own (`sidebar-icons.tsx`), in colour: blue tables, teal views, purple functions, pink procedures. Never amber (not applied yet) or red (a problem).
8. **One status bar.**
9. **Tabs hold a name and at most one mark.** Equal padding on both sides; no space kept for a hidden button. The close button sits on the active tab, and slides over the end of another tab's name when it is pointed at, without moving anything. Unsaved is an amber dot, running a small spinner, both in the same place. Long names shorten; tabs that don't fit are in a list at the end of the strip. Any tab drags to any place; Escape puts it back.
10. **Stronger outlines** (Settings, off by default) draws an edge of at least 3:1 around every field, for people who need it. It also follows the system's high-contrast preference.
11. **Pages fill the width from the top.** Settings is a grid of tiles: one column, then two, then three as the page widens.
12. **No unused space inside a control's popover.** A calendar's days stretch to the width of the box they are in.
13. **True and false** read as those words everywhere, however the database stores them.

Kept: 28 px controls, continuous corners, Graphite dark, Barlow Semi Condensed, amber for proposed changes only, the cursor table.

## Colour

| Token | Light | Dark |
| --- | --- | --- |
| Shell | `#eceef1` | `#111316` |
| Sheet | `#ffffff` | `#1a1c20` |
| Floating | `#ffffff` | `#24272c` |
| Field being typed in | `#ffffff` | `#131518` |
| Text, second, third | `#181d29` `#4b5363` `#586070` | `#e9ebee` `#b3b8c1` `#979daa` |
| Field and group | `rgb(24 34 58 / .06)` | `rgb(255 255 255 / .065)` |
| Pointed at | `rgb(24 34 58 / .11)` | `rgb(255 255 255 / .12)` |
| Line | `rgb(24 34 58 / .08)` | `rgb(255 255 255 / .07)` |
| Main button | `#173f9e` | `#3a68cc`, white text |
| Links, focus, keys | `#173f9e` | `#9dbcf0` |
| Selection | `#e6ecf9` | `#26324a` |
| Proposed line, text, fill | `#b8770a` `#7d4e00` `#fdf5e4` | `#e3a22c` `#f0be62` `#2f2819` |

Radii: controls 9 px, groups 12 px, sheet 14 px, dialogs 18 px, all drawn as continuous corners.
