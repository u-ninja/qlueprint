# Project rules

## UI and UX work

The design source of truth is `docs/design/quiet/` (look, controls and forms),
`docs/design/blueprint/` (“Solid and dashed”, the idea; Quiet wins on look) and
product-spec §4; `docs/design-system.md` describes what has shipped so far;
skills guide execution, they don't override it. For any change in
`apps/desktop/src`:

- While building: follow `frontend-design`, `ui-typography` (quotes, dashes,
  spacing, hierarchy) and `bencium-controlled-ux-designer` (stay inside the
  existing design system rather than inventing new styles).
- Working from a UI reference (a `docs/design/` mockup, a prototype, a
  screenshot, another app): don't copy it verbatim. Adapt it to the screen,
  then run `unslop` on the result to strip generic/AI-slop patterns. Take its
  direction, palette and type from Solid and dashed, not from `unslop`'s own
  picks. Do this before the `web-design-guidelines` check below.
- Use `ui-ux-pro-max` for `--domain` / `--stack react` lookups (UX,
  accessibility, charts). Don't use its `--design-system` or `--persist`
  output: the palette and typography come from Solid and dashed.
- React code: follow `react-best-practices` (skip its Next.js/server rules, this
  is a Vite SPA) and `composition-patterns`.
- Before committing UI changes: run `web-design-guidelines` on the changed
  files and fix what it finds.

## Before committing

Run `/simplify` on the pending diff and apply its fixes: reuse existing code
instead of duplicating it, and remove anything unused (dead code, imports,
files, dependencies) that the change introduced or left behind.

## Git commit messages

Every commit body must end with a status section before the
`Co-Authored-By` trailer, so the git log works as a progress tracker:

```
Pending:
- unfinished or known-broken parts of this change

Next:
- the best next step(s) to pick up, most important first
```

Keep each list short (1–5 bullets). Write `Pending: none` if nothing is left
open. To see where work stands, read the latest commit's `Next:` section.

## Team agents

`.claude/agents/` holds 45 agents in 11 departments (four each, five in Program &
Delivery), each named (`liv`, `ben`, `nat`, …). `ullas`, the orchestrator, is the
main session's default agent (`.claude/settings.json`) and does the delegating.
Who they are is in `.claude/team/ROSTER.md`; how they work together (gated stages
for risky work, two-week sprints for the rest, definition of done, hand-offs) is
in `.claude/team/CHARTER.md`.

**Delegate by default.** Any task beyond a trivial edit goes to the agent whose
department owns the files (the routing table is in the charter), not done inline
in the main session. Use the fewest agents that cover a task. Each has a fixed
model tier (opus for the orchestrator and 7 architecture and security roles,
sonnet otherwise) and loads only the skills its work needs; brief them with exact
files and ask for short answers.
They advise and build; they never commit unless asked.

**No agent is the project owner.** Only the person can approve requirements,
designs, commits and releases; the charter's gate table says where.

**Keep the team current.** When a task adds a new app, package, service, language
or major subsystem, or touches files no agent owns, run the `agent-team-setup`
skill in grow mode before finishing: add or update the owning agent, then the
roster, routing table and counts.
