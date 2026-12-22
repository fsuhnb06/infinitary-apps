# macOS's question about other apps' data

macOS protects the folders where other apps keep their private data.
When a process the app started reads one, macOS asks a person "Infinitary would like to access data from other apps."
It names Infinitary because Infinitary started the crewmate, and the crewmate never sees the dialog: its command waits until a person answers.
A crewmate's search of the whole disk or the home folder is what walks into those folders (INF-1217).

## Fewer searches

A crewmate names a folder instead of searching for it:

- A crewmate's `tasks` with `projects` true lists every project's key, name and folder on the computer where the first mate lives (`TaskQueryReach.projectFolder`, `src/core/tasks/taskQuery.ts`).
- A by-key `tasks` read names `computer`, the computer the task's crewmate ran on, and `evidence_folder`, its evidence folder there (`CrewToolHooks.taskQueryReach`), so a file on another computer is a gap to report rather than a search.
- The crewmate's evidence note says to search only folders it can name, never the whole disk or the home folder (`crewmateEvidenceNote`, `src/core/pi/piResources.ts`).
  It sits in the per-task note, outside the crewmate's fixed context (`tests/crewmate-fixed-context.test.ts`).

Nothing blocks a crewmate that searches widely anyway; that search still raises the dialog.

## Links in the app's own folders

A crewmate can make a link anywhere in its working copy or in the personal workspace, and a repository can commit one.
A read through a link into a folder macOS protects, such as Documents, Desktop, Downloads or iCloud Drive, waits in the kernel until a person answers macOS's question, and holds the thread that made it: the engine's own thread for a synchronous read, one of the four shared file-system threads for an asynchronous one.
So the engine's own reads in those two folders judge each link first, and that walk awaits (`insideFolder`, `src/core/insideFolder.ts`), so the wait never lands on the main thread.
Each part of the path is looked at without following it, and a link is followed only when its target stays inside the folder; one that leaves answers nothing, and nothing beyond it is read, written or removed.
A link that stays inside, such as `CLAUDE.md` naming `AGENTS.md` or `.claude/skills` naming `.agents/skills`, still serves what it names.

The reads it covers:

- A working copy's instructions and skills, for every crewmate (`src/core/session/projectResources.ts`).
  A Pi crewmate's project skills are loaded by the `SKILL.md` file Pi is handed, never by Pi's own folder walk, which follows every link it meets; so like a Claude or Antigravity crewmate, it finds one skill per folder directly under `.claude/skills` and `.agents/skills`.
- The Claude skill gate's read of a working copy skill's `SKILL.md` before each Skill call, judged from the working copy's root: a skill whose file, folder or a folder above it now leads out is held as one that declares hooks.
- A working copy's `pnpm-lock.yaml` before the install at a crewmate's start: a lockfile that leads out is skipped, and so is the install.
- Moved work, when it is unpacked into the new working copy and when a path named to keep is packed: each place is looked at as a link first (`src/core/workspace/workMove.ts`).
- The personal workspace's panels: finding a panel at a turn's end, its manifest, stamp and entry files, the compiler's `cards/` folder and local imports, the sources the panel lint reads, and the list of panels to take off.
- The personal workspace's seed: a managed file or skill folder that is a link, or a managed skill folder that holds one, is replaced by the app's own copy, which removes the link and never what it names.
  When `.claude/skills` itself leads out, no skill is seeded.
- The first mate's sequences file, served as unreadable when it leads out, and the older panel instructions file.
- The personal runbooks folder: its look and its watch, which go to the folder above it while it is a link, and the panel paths a runbook's manifest names, looked at only after the walk that refuses a runbook holding a link (`src/core/runbooks/`).
- The standby record, which looks at a path its watch names without following it, as its own walk leaves links out.
  A file counts as a database by a SQLite sidecar beside it only when that sidecar is a plain file, and a database with a link at a sidecar's name is never opened, since SQLite opens its sidecars by name.

What it does not cover:

- A path a crewmate, the first mate or a person names, such as a file a Pi crewmate's tools read: that is a model's or a person's choice, not the app's own folder.
- Git, which reads a working copy in its own process, and the working copy's root itself.
- A link made between the look and the read: they are two calls.
- A special file that is not a link, such as a named pipe.
- The person's own Claude skills and plugins, and installed panels, which the app copies or links from folders the person chose.

## The dialog's reason

The app ships `NSAppDataUsageDescription` in `electron-builder.yml`, which the local app's config inherits, and `tests/release-contract.test.ts` holds its words.
They say a crewmate's search reached another app's files and that Don't Allow is usually fine.
The dialog shows the same words for every such question, so they cannot name the task; the task's own record does (below).

## The privacy watch

On macOS the app reads macOS's own privacy log while it runs (`AppDataWatch`, `src/core/privacy/appDataWatch.ts`), with `/usr/bin/log stream --style ndjson` and a predicate on tccd's `AUTHREQ_` lines.
A live read needs no password on an administrator account; where it cannot start, the watch ends quietly and records nothing.

1. A request's context line names its service; the watch keeps `kTCCServiceSystemPolicyAppData` requests only.
2. Its attribution line names the process macOS holds responsible and the process that reached the data; the watch keeps a request whose responsible process is the app's own.
3. It finds the task: the process, or the nearest of its parents, works inside a live task's working copy on this computer (`taskOfProcess`, through macOS's `ps` and `lsof`).
4. If the request still has no answer once the task is found, the task's timeline gets a progress line from the host that it waits on macOS, which stands as its Now.
5. When macOS writes the result line, the timeline gets a second line naming the answer, Allow or Don't Allow.
6. If the log reader ends on its own while a task still waits, that task gets a closing line saying the app can no longer tell when macOS has the answer, so the waiting line never stands for good.

A request macOS answers at once from an earlier choice shows no dialog and records nothing.
One search's several requests make one waiting line and one answered line.
The words are `PRIVACY_WORDS`, owned by the watch.

What it does not cover:

- A task on another computer that runs work: the watch reads this computer's log, for this computer's crewmates.
- The log's format is Apple's and undocumented, so a macOS update can change it; the parser reads only the fields above and passes over any line it cannot read.
- It reads a request that waits on a person by the same three lines, its result written once the person answers.

A development run takes a stand-in for the log reader, `INFINITARY_PRIVACY_LOG`; every journey runs one that prints nothing unless the spec names its own (`tests/helpers/privacyLogStandIn.ts`), so no test reads this Mac's own privacy log.
`tests/e2e/macos-privacy.spec.ts` prints a real request's lines from inside a seeded task's working copy and reads the task's Now.
