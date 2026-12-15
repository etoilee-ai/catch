# ADR-0011: Folders macOS protects are read only after the user chooses to

- Status: accepted, 2026-11-25

## Context

macOS asks the user before an app first reads in Desktop, Documents, Downloads, iCloud Drive or on
another volume, and asks only once: the answer stays until the user changes it in System Settings.
The question names the app that is responsible for the read, which includes the agents Catch starts.

Catch read in those folders on its own. Every sync observed each new working directory (ADR-0001 §7)
and observed again every 30 seconds any it could not read; the home page, the artifacts page and a
project's page listed the files agents wrote, checked whether each still existed, read titles, web
pages and READMEs, and read again after every sync. A user whose project was on the Desktop saw macOS
ask the moment Catch opened, without having done anything, and the bundle carried no usage
description, so the question did not say why. After a refusal the lists showed the files as moved or
deleted. ADR-0001 §7 already required that the question come at a deliberate moment.

Apple's guidance is to ask when the user uses the feature that needs access, to explain it in the
usage description, and, when a screen comes first, to give it a single button that leads to the
system's question. No API reads macOS's answer without asking; reading is the only way to learn it.

## Decision

1. **What Catch does by itself never reads in a folder macOS has not been asked about.** A sync
   keeps a conversation there pending until its project identity can be read; lists, search,
   project purposes and context name the files agents wrote without reading them. Only the user's
   own actions read there: asking for access, previewing or opening a file, continuing a
   conversation in its agent.
2. **macOS was asked once the user let Catch in, and the answer is read from the folder.** Asking
   is recorded in `settings.db`, and only that record counts: an observation, even one of the folder
   itself, may come from the command line, which shares Catch's data and whose reads macOS answers
   for the terminal, or from an older Catch. Once macOS was asked, opening the folder asks
   nothing, so Catch opens it to read the answer: refused or allowed. A working directory refused
   for its own permissions does not refuse the folder. Access turned off or on in System Settings
   changes nothing Catch stores, so the UI reads the answer again when the user comes back to the
   window, and reads files there again once it changed. A user who already answered macOS for an
   older Catch sees the step once;
   continuing asks nothing.
3. **The user asks for access per folder**, as macOS grants it, from where the folder's projects
   are shown: the home page, the project's page and settings, which also lists a folder that holds
   only files agents working elsewhere wrote. The step opens the folder, which makes macOS ask, and
   records that it asked, which holds where no conversation ran; it then observes unresolved working directories and groups conversations again from what it found, including worktrees outside the folder whose `.git` file points into it. The path policy is checked before following each Git metadata reference; discovering an indirect protected path records the dependency without reading there.
4. **A refused folder is not read for lists.** Syncs still observe its working directories, which
   macOS refuses without asking, so their projects are found once access is turned on. The UI
   offers System Settings instead of asking again, and a file there that cannot be read is reported
   as not allowed, never as moved or deleted.
5. **The bundle declares a usage description for each protected place**, in English and Chinese,
   saying what Catch reads there and that the agent works in the project when the user continues a
   conversation.

Windows has no such protection, so nothing changes there.

## Consequences

- No question appears at startup or during a sync. The first question comes right after the user
  chose to continue, with Catch's reason in it.
- Until the user allows a folder, conversations without a reliable project identity appear in “pending project grouping”, remain readable, and do not count as projects. Existing reliable observations keep their confirmed root. Allowing the folder retries direct and indirect dependencies and groups confirmed conversations under the repository. What the user set about such a project (its name, colour, purpose, hiding, merges and
  conversations put there by hand) moves to the repository's project, whose own settings win.
- Removable and network volumes are not gated yet: they are not in the list of folders above and
  would need their own way to find which volume a path is on.

Scheduled collection uses a separate process policy and never inherits these foreground grants;
see [ADR-0017](0017-scheduled-macos-archiving.md).
