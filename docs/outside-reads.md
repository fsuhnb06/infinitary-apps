# Outside reads

Every read of a folder a person or the first mate names outside the app's own folders runs in a short-lived helper process that the engine starts without waiting and kills 3 seconds after it started.
This page owns that rule, the places the app never reads, and the proof.

## Why

macOS holds a read of a protected folder (Desktop, Documents, Downloads, iCloud Drive and other cloud folders) in the kernel until the person answers a question, or for as long as the cloud service takes.
A timeout raced against a promise frees the engine's main thread but not the thread that made the read, and Node's threadpool has four of them, so four held reads stop every later file read.
Only a process that can be killed gives the thread back, so the read lives in one.

## The helper

`OutsideReader` (`src/core/outsideReads/outsideReader.ts`) starts one helper per order: a search, a folder check, a listing, a file check or a program check.
The helper (`outsideReadProcess.ts`) runs the order (`outsideOps.ts`) and streams what it finds, so what arrived before the kill counts.
The app starts it as an Electron `utilityProcess` (`src/main/host/outsideReadProcess.ts`); tests start a plain `fork` of the same bundle.
`KILL_AFTER_MS` (3000) is the helper's whole life.
The kill is `SIGKILL` sent to its pid, because `UtilityProcess.kill` sends `SIGTERM`, which a process waiting in the kernel never reads.

An order ends as done, killed (what streamed so far, plus a note that the rest had no answer), held, refused or failed.
At most four killed helpers may be alive and not yet exited (`MAX_LINGERING`); past that an order answers held at once, starting nothing.
A helper ends itself when the process that started it goes away, even with its read still held; the app's utility process does so with the app (`tests/e2e/outside-read-helper-ends-with-app.spec.ts` kills the app's main process with a read held), and a forked one (the tests') ends itself when its channel to the parent closes (`outsideReadProcess.integration.test.ts`).
A reader with no spawner (a test of the readers alone) reads in its own process.
The home engine and a computer that runs work each name the reader that starts helpers (`setOutsideReader`, from `RepoRegistry` and from `startHelper`), so a named path in either process is looked at by the same killable reader; `namedSites.test.ts` and `placedOutside.test.ts` fail when either naming is missing.

## Places never read

On a Mac, `droppedPlaces` (`droppedPlaces.ts`) names them: `~/Documents`, `~/Desktop`, `~/Downloads`, `~/Library/Mobile Documents` and `~/Library/CloudStorage`, and a project search also drops `/Volumes`.
Each is matched in its data-volume form and its real-home form too, and without regard to case on macOS and Windows.
Nothing looks at one, including through a link:

1. The reader judges a path's text before it starts a helper.
2. In the helper, `resolveGuarded` walks the path one component at a time with `lstat` and `readlink`, judging each step's text before looking at it, so a link into a dropped place is refused without a read of the place.
3. A listing marks an entry that is or links into a dropped place as `protected` without opening it.

The words a refusal carries are in `droppedPlaces.ts`: the first mate is told to ask the captain to move the project and name a new path, and a person is told to choose another folder.

## The doors

- **Project search** (`src/core/workspace/projectLocator.ts`): one helper order for the home's project folders (`projects`, `code`, `src`, `work`, `dev`).
  The answer names the folders never read and tells the first mate to ask the captain to move the project and propose the new path, and names the folders that gave no answer and points to Choose folder for those; a managed project in a never-read place is answered as never read, not as no git repository.
- **Project setup** (`projectSetups.ts`, `repoRegistry.ts`): a folder is checked in a helper (`folderCheck.ts`) before it is adopted, chosen as the projects folder, or chosen as a project's new folder, each folder of a batch proposal included, a row refused by itself (`checkDetails` vets it first, and `configure` takes the real path from that answer and never reads the folder itself); the saved projects folder is checked in a helper on every clone, new project and setup check.
- **The files command** (`src/core/files/fileReach.ts`): a listing and a file check each run in a helper, after a refusal by name; a card's named file and a file a panel keeps are looked at in a helper too (`inspectCardFile`, `src/core/personal/panelKeptFiles.ts`).

- **A path a crewmate, the first mate or a person names** (`src/core/outsideReads/namedPath.ts`): `namedPath` gives its real path and kind from a helper, or refuses it, before the engine's own process looks at it; `namedPathWithin` and `plainWithin` look at each part inside a working copy or card folder with `lstat` in the engine, without following a link, and start a helper only for a link or a path that leaves it.
  A path whose text is a place never read is refused by that text even inside such a folder, since a task that works in place in the home folder starts there.
  It stands before a fenced session's read (`fencedReads.ts`), a resumed shell's folder (`claudeShellFolder.ts`), a feedback body file (`axi/channel.ts`), a handed-on file (`handoverFiles.ts`), a stop's registered folder (`leftoverPrograms.ts`), a card's body file, pictures and presentation part (`cardBodyFile.ts`, `cardImages.ts`, `changePresentation.ts`), a browser attachment (`browser/pageActions.ts`), a bring's file, folder and program (`secrets/bringSource.ts`), a plugin folder (`plugins/pluginSource.ts`) and the chosen connection file, which is not watched until it answers (`pi/customApiFileSource.ts`).
  A plugin folder's copy (`copyPlainTree`) judges each folder below it by its text before reading it, and a place never read below it, such as Downloads in the home folder, refuses the install.
  A cited path in a working copy (`knowledge/sources.ts`) is looked at one component at a time without following a link, after the working copy's own place is judged by its text.
  The places are dropped on a Mac only (`droppedPlaces.ts`); elsewhere `namedPath` still looks in a helper, and a Windows path is walked from its own drive root.
  A helper that fails or cannot start is refused in words ("could not be looked at"); only a failed run reporting ENOENT or ENOTDIR means nothing is there.
- **A panel's id** (`personal/panelBuildTools.ts`, `liveWorkspace.ts`): `lint_panel` answers an id that is not a panel id by its text, and the walk of a panel's files reads nothing when the id leaves the personal workspace or its folder links out of it (`insideFolder`).
- **A crewmate's Pi file tools** (`src/core/pi/crewFileTools.ts`): read, edit, write, grep, find and ls stand in place of Pi's own, because Pi's tools touch the path they are handed before any operation the app can give them.
  A path inside the working copy with no link on the way runs as Pi's own; any other path, as Pi resolves it (`piToolPath`), goes to `namedPath` first, and the tool is handed the real path the helper found.
  Its ls lists a folder outside the working copy in one helper, which judges each entry by its text, and in the working copy follows a link only to a target inside it with no link on the way, looking at any other link in a helper.
  An entry that was not read stays in the listing with why, where Pi's own ls leaves out an entry it cannot look at.
  A fenced session's read (`fencedTools.ts`) checks the path a call names before Pi's own look at it.
  A crewmate on Claude or Antigravity reads with its own program's tools, in that program's process, not the engine's.
- **An MCP server's line** (`integrations/providers/mcp/mcpNamedProgram.ts`): a program the line names by its path, and the program in each folder of a search path the line sets, goes to `namedPath` before the engine checks that it can run, at the real path the helper found (`lookedProgram`).
  On Windows the same look happens first (`lookBeforeWindowsFind`), and the engine then still refuses a file the shell would open in an app.
  A line that keeps a key in Secrets has each argument looked at as Secrets binds it (`programSecretBroker`): one in a place never read starts as written and is left unbound, as an argument naming no file is, and one the helper gave no answer for stops the start with words that say so in Settings (`argumentsAnswer`).
  Settings shows a refusal in the person's own words from the catalog, by the refusal's typed reason (`NamedPathRefusal.reason`): a place never read, no answer in time, or not looked at.
- **A run Secrets binds** (`secrets/recipient.ts`, `secrets/programBroker.ts`): the working folder, the program, each file argument and the interpreter a script's `#!` line names go to `namedPath` unless they lie inside the task's working copy with no link on the way (`namedFile`, `plainWithin`).
  An interpreter a `#!/usr/bin/env NAME` line names is looked for in each folder of the search path through a helper, and a NAME holding a path separator is left unbound.
  A folder, program or interpreter the helper refuses is answered as the run's `folder`, `program` or `interpreter` problem; a file argument it could not look at refuses the run as `unavailable`, because the run would otherwise neither bind that file nor leave it out.
  The folder, the program and a file argument carry why the helper did not read them, so the pre-check's words say the path is in a place never read or did not answer, never that it is not there; an interpreter the helper refused is answered as one that could not be checked, with the way to name it as the program instead, whose answer then says why.
- **A run's settings file's folders** (`src/core/hostEnv.ts`): each folder the file's `path` names goes to `namedPath` as the core starts, at most `SETTINGS_LOOKS_AT_ONCE` at a time and a folder named twice in the same text once, and joins the search path only after that answer, so no program search walks it first, through the process path either (`lookAtSettingsPath`, called in `services.ts`).
  A folder the helper refused - reached through a link into a place never read, silent, or not looked at - stays off the search path for the run, and the run's output names it and why, as does one whose listing finds it now leads into such a place; one with nothing there is kept, since the helper answered for it.
  Each file in a kept folder is a program only as a helper said (`isExecutable` and `programsKeptIn`, `src/core/userBin.ts`; `namedPrograms`): its entries are checked in one helper before the folder joins the search path, and a file a search names there later is checked in one off the engine's thread, so Claude's and Antigravity's locators, the crew shell's and every other program search never look at one in the engine, and one that leads into a place never read is no program and is named in the run's output.
  The helper walks each file by the very name a search joins to the folder's text and answers for that name alone, so its answer never stands for a file another case of the name, or a link followed by `..`, reaches; folders are told apart by their exact text, so two whose names differ only in case are each looked at, and a folder the process path names only in another case of a named one gets its own look and stays off unless the helper kept it.
  A listing that fails answers for none of the folder's entries, and the run's output says so; each folder's names come back before its entries are looked at, so a look the helper's time limit stopped marks only the file it stopped at as no program and leaves the files after it for another look.
  A later listing that lacks a name takes back an earlier answer for it, unless it holds the name in another case or Unicode form, which on a disk that folds them is the same file; a listing from a look begun earlier never replaces a later one.
  At most `PROGRAM_LOOKS_AT_ONCE` (four) such helpers look at once, and a file asked about again is answered by a look already asked for it only when that look began after the asking start did.
  A start that can wait - Claude's client check and start, Antigravity's sign-in, session and usage read, and an MCP server its line names by its bare name - first has a helper answer afresh for each place its search tries in those folders, until the first program the search would start is known, by that answer or, in a folder the file does not name, by the engine's own check in the search's order (`programsAnswered`), so a program put there after the look is found in its own turn, ahead of a later folder's; for Claude's client that place is the file `CLAUDE_CLI` names when it is set, or its unpacked copy beside the app's archive.
  The places not yet answered ahead of the first program known are asked about in one look, so a later place that look is held on holds the start until the look ends, at most the helper's time limit, and none after the first program found is asked about again.
  Claude's version cache keys on the file identity that answer gives (`settingsProgramLook`), and the engine lists no Node version folder nor Applications folder under a folder the file names: a helper's listing gives their names under a kept one, and none comes from a refused one (`settingsFolderNames`; `nodeVersionDirs`, `claudeCli.ts`; `listFolder`, `agyExecutable.ts`).
  A program a Secrets run or a bring names by its bare name is looked for in such a folder through `namedPath` (`searchPathFile`, `secrets/recipient.ts`).

A new read outside the app's own folders goes through `OutsideReader`.
The wait check ("Before a change merges" in `docs/freeze-recorder.md`) refuses a new synchronous `node:fs` read on the main thread, and allows the two non-following link reads in `src/core/insideFolder.ts`.
A path a person, a crewmate or the first mate names is looked at in the helper before the engine reads it, so a folder macOS holds behind a privacy question cannot hold the engine.

## The proof

`tests/e2e/outside-reads-freeze.spec.ts` launches the built app on a scratch home through `tests/e2e/launch.ts`.
`INFINITARY_OUTSIDE_READ_HOLD`, a named pipe with no writer, makes each helper open the pipe before its first read, which holds it as macOS would; a packaged app drops the switch.
The spec drives project search (a scripted first mate turn calling `locate_project`), project setup of an existing and a missing folder, a folder offer and the projects-folder setter for `INFINITARY_FREEZE_PROOF_MS` (20 seconds by default; the proof run uses 5 minutes), while it asks the window for the app's health and makes an HTTPS request to the device port every 200 ms, which only the engine's own code answers.
Each answer must say the folder did not answer, no probe may take a second or longer (the spec asserts it, and its `@perf` report prints the numbers), no order may outlast its helper's life, and no helper may be left when the driving ends.
It prints the probe count, the slowest answer and the helpers seen, at most at once and left.

## Not covered

A helper held by a real macOS prompt, not the pipe, is not known to die on `SIGKILL` here.
The files command cannot be reached from the app's window: its held read is shown with a real helper in `src/core/outsideReads/outsideReadProcess.integration.test.ts`, not in the journey.
A project already added is the app's own: the registry reads its folder (`existsSync` in the folder move's check), the fleet root's links and, right after a helper found it answering, the names in the projects folder (`nameTaken`); the places' own stats that `FileReach` takes of the app's sign-in folders and the card file's size, hash and copy follow a helper's answer for the same path.
The registry's, `FileReach`'s and the card file's own calls follow a helper's answer for the same path; the hash is taken in `handoverFiles.ts`, which hashes whatever file it is handed.
A crewmate's Pi file tool handed a path the helper looked at reads, writes or lists it in the engine after that answer, as `FileReach` does; read tries the other spellings of the whole path Pi tries (`resolveReadPath`), such as its decomposed Unicode form or curly quotes, which can name a folder the helper never looked at; find looks for a `.git` folder in each folder above its search root; and grep reads the lines around a match of a file its search program found without following a link.
A run's settings file (`src/main/runSettings.ts`) is read in the engine before the app is ready, when Electron cannot start a helper (a utility process) yet; a path in a place never read is refused by its text first, and a link on the way into one is followed.
A folder its `path` names in a place never read is refused by its text there too.
A program search on the engine's thread cannot wait for a helper, so for a file in a kept folder it answers from the helper's last answer, which stands for `PROGRAM_LOOKUP_KEPT_MS` (a minute) before a search asks again off the thread: a file with no answer yet, such as one put there after the look, is no program to it until the answer arrives, and a program the engine starts is reached through whatever its links say when it starts.
Outside those folders, a program a Secrets run names by its bare name, or an MCP server's line names by its bare name with no search path on the line, is found on the app's own search path in the engine (`onSearchPath`, `findOnPathLater`), and Secrets checks a bound program's folder, program and file arguments again in the engine right before it starts, after the helper answered for each.
The chosen connection file is watched and read again on its typed path in the engine after the helper's one answer for it (`pi/customApiFileSource.ts`).
A file the person picks in the system's file dialog or drops on the composer (`inf:files:choose`, `inf:files:inspect`), and the Secrets recovery archive and key picked in the system's dialog (`host/secretRecoveryDialogs.ts`), are looked at and read in the engine: macOS lets an app read what the person picked or dropped without asking, and the never-read places would refuse a picture attached from Downloads.
