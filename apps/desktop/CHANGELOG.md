AI# Changelog

Shown in the "What's new" window after an update. One `## version` heading per release, one `- ` line per change.

## 0.5.0

- New look: a calmer design with new colours, chosen fonts, coloured icons for databases and tables, and a mouse cursor that shows what a click or drag will do
- Settings: a redesigned page of tiles for theme, fonts and the rest, replacing the old list
- Tabs: drag a tab to reorder it
- Stop a running query: press Stop, Ctrl/Cmd+. or choose Stop in the Query menu; the earlier results stay, and closing a tab or disconnecting stops its query too
- Export a whole table: save every row, not only the loaded ones, as CSV, JSON or INSERT statements, with progress and Stop
- Import CSV: pick a file, match its columns to the table’s, check the first rows and any problems, then import everything or nothing. Handles quotes, NULL, other separators, other encodings and large files
- SSH tunnels: connect to a database through an SSH server, and confirm the server’s host key the first time
- Changes panel: View SQL shows the exact statements before you apply them
- JSON editor: edit JSON cells as fields or as text, with long numbers, decimals and field order kept as they were. Saving writes only what you changed
- Create, rename and drop databases, schemas and tables from the explorer
- Fixed result columns going missing when a query returns no rows

### Known limits

SSH tunnels are tested only with PostgreSQL so far; MySQL, MariaDB and SQL Server, and sign-in with a key or the SSH agent, are still to come. The macOS and Linux builds are untested. The installers are not signed, so Windows and macOS warn on first launch. If you go back to 0.4.0 after using SSH tunnels or CSV import, its Audit log page can’t open, because it doesn’t know the new entries; 0.5.0 and later show unknown entries instead. Opening a specially crafted SQLite file together with its `-wal` file could expose a little of the app’s memory in query results (RUSTSEC-2026-0459, also in 0.4.0); only open SQLite files you trust until 0.5.1 fixes it.

## 0.4.0

- Open and save SQL files, and browse, search and rerun local query history
- Removed scheduled queries

## 0.3.4

- Create local database: leave the password empty for a passwordless login, and use root as the user for MySQL and MariaDB
- Fixed connecting to MariaDB with an empty password

## 0.3.3

- Fixed saving a SQL Server connection with Microsoft sign-in failing on Windows with "Couldn't use the system credential store"

## 0.3.2

- Table graph: relationship lines now run straight between two tables and end at the right columns, instead of looping behind them
- New loading spinner

## 0.3.1

- Updates: see what's new in a version before you install it, with download progress
- Fixed Create local database failing on macOS with "error getting credentials"

## 0.3.0

- Table graph: right-click a table in the explorer and choose View graph to see it with the tables it references and the tables that reference it, in a tab; each table can show its own connections, and a schema's menu has Show schema graph
- Edit a table's structure from the graph, the table inspector or a table's grid: add, rename and drop columns, add and drop indexes, link a column to another table, create and drop tables. Changes wait in the Changes panel as exact SQL until you apply them
- Fixed table details failing on PostgreSQL with "cannot cast type boolean to bigint"

## 0.2.2

- Date editor: pick a time zone for timestamp-with-time-zone columns; the value is saved in the column's zone

## 0.2.0

- Schedules: run a query on a timer, with each schedule's last runs shown (new Schedules view in the left rail)
- Closing the window keeps QluePrint running in the tray while a schedule is enabled; Quit is in the tray menu
- Settings › Background: start QluePrint at login, hidden in the tray

## 0.1.10

- A "What's new" window opens once after each update

## 0.1.9

- Row toolbar under every result: add, delete and duplicate rows, refresh, export to CSV or JSON, and a row limit
- Database and connection pickers have a search box
- Flatter buttons in light mode
