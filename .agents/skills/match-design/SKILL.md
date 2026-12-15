---
name: match-design
description: Make a change to what the Catch v1 desktop UI shows match the v1 design — reading the page's render, board source and notes in docs/design/v1, building with the theme's tokens on the design's sample data, taking the screens on the real engine, comparing them with the design's renders, and writing the pull request's 「设计对照」. Use before and while changing any page, component or style under apps/desktop/ui, and when reviewing such a change.
---

# Matching the v1 design

The design in `docs/design/v1` is the standard for the UI. A page is done when its screens match the
design's renders, apart from differences the user approved. Looking like the rest of the app is not the
standard; the design is.

## Before you start

1. Read `docs/design/v1/README.md`: which design board and renders belong to the pages you touch, the
   notes for those pages, and the differences the user already approved.
2. Look at the renders (1280 × 800 at twice the pixels). For exact values — sizes, paddings, gaps,
   radii, colours, font sizes and weights, row heights — read the board source
   `docs/design/v1/source/<Board>.dc.html`: everything is an inline style, so search for the text
   next to the element you build.
3. Read the page's notes. They say what question the page answers, what it shows and what it leaves
   out on purpose; something the notes leave out is not added.
4. Start with what the user is trying to do and prefer familiar patterns from Catch and the platform.
   Ask whether the user can find the next action, predict its effect, and tell what happened.
   Verify those judgments in the engine preview walkthrough.

## While building

- Colours, type, spacing and corners come from the roles in `apps/desktop/ui/src/shared/theme.css`.
  If the design uses a value the theme lacks, add it there: a palette value (the raw value, named by
  what it is) and a role that reads it. Never write it into a component; `tests/tokens.test.ts` fails
  on literals and on components reading the palette.
- Use the design's wording as the copy (Chinese first, English beside it in the module's
  `defineMessages`).
- The design's states are part of it: hover, selected, open menus, tooltips, empty and error states
  (`States.dc.html`). Build the ones the page has.
- So are the waits the design does not draw: what a read shows before it answers and what an action
  shows while it runs (`apps/desktop/AGENTS.md`, `decisions/loading-states.md`,
  `decisions/action-feedback.md`). Hold the call on the engine (a shot's `prepare` with
  `server.control({ method, hold: true })`) and capture
  each wait and failure beside its base version; a held action's spinner appears only after
  `PENDING_DELAY_MS`, so wait on `aria-busy` and past that delay.
- Screens run on the real engine over `fixtures/engine-preview/design`, the design's own sample as
  agent records. When a page needs data the sample lacks, take it from the board's script in its
  source (the `this.convos`, `this.arts`… the board draws from) and add it to the fixture's
  generator; never make up other content. Unit tests keep using `tests/fixture.ts`.

## Compare

1. Export a `shots` array from a `*-screens.ts` module under `apps/desktop/ui/scripts/` for the
   page or state you add or redraw. Name each picture after its design render, or use `extra-…`
   for a state the design does not draw. Reach states clicks cannot reach with the server's
   `faults` or controls in `prepare`; pass reset options through `server.startOver({ start })`
   inside `prepare`. Install native stand-ins with `page.addInitScript` in `act`, then call
   `page.reload()` before interacting. Set `light: true` on a shot to capture its light variant as well.
   Run `pnpm --filter @catch/desktop-ui screens`; the pictures land in `apps/desktop/ui/screens/`
   at the design's size and scale.
2. Put each screen beside its render and go element by element: layout and alignment, sizes and
   spacing, type (size, weight, colour), colours, borders and corners, icons, copy, and every state.
   Fix what differs.
3. Walk through each changed interaction in the engine preview (`dev:engine`) from the screen the user first sees.
   Check whether the next action is apparent, take it, and verify the result. Exercise any dismiss
   action and check what it affects. For recovery flows, inspect readable content and status during
   recovery and after it settles. Verify that any technical details start collapsed.
4. When the action hierarchy changes, capture the base version first, using a separate checkout if
   needed. Save the base images outside `apps/desktop/ui/screens/` before taking the updated shots,
   since the screenshot command writes to the same paths. Use the same sample data and starting
   state for both versions.
5. What still differs must have a reason the design cannot meet: real data the sample does not show,
   or a product decision. Write each one down for the pull request.

## In the pull request

The comparison happens locally; the pull request needs no pictures and does not wait for CI. Add a
「设计对照」 section. For each page the change touches: the design render (a link to the file in
`docs/design/v1` on the branch), the names of the screens you compared with it and a list of the
differences left, each with its reason. When the action hierarchy changes, also say what differs
between the base and updated screens. A difference the user has not approved is a review finding;
once approved, record it in its own file in `docs/design/v1/decisions/` and link the file in the pull
request. Update that file when the decision changes.

In Verification, record the interaction you exercised and the observed outcome. When reviewing a UI
change, take the screens on the branch, repeat the interaction check, put each affected page's screen
beside its render, and check that the list of differences is complete.

## When the design changes

Follow 「怎么更新」 in `docs/design/v1/README.md` in a pull request of its own that says which pages
changed, so the UI work that follows can point to it.
