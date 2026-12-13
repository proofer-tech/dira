---
title: "Install the dira app on macOS"
description: "Install the dira app on macOS: download the .dmg from the latest release, drag it into Applications, then get an Apple Silicon Mac and Claude Code ready."
---
# Install

Download the `.dmg` from the
[latest release](https://github.com/proofer-tech/dira/releases/latest), open it, and drag
`dira.app` into `Applications`. The app fetches updates on its own (see [Updates](#updates)
below). If you were using the old dira app, read
[Moving from the old app](#moving-from-the-old-app) first.

## What you need

Two things. Even if you have neither right now, following the order below gets you there.

### 1. An Apple Silicon Mac

The app runs here and nowhere else. Open the Apple menu at the top left and choose
`About This Mac`. If `Chip` starts with `Apple M`, you are fine. On an Intel Mac the app will
not run, and your route is
[Running the engine without the app](#running-the-engine-without-the-app) below.

### 2. Setting up an engine

To drive dira you need one LLM engine you can call from the CLI. That is what a worker starts
when it takes a ticket, so without it a ticket never moves out of `Open`. The default is
[`claude`](https://claude.com/claude-code).

Open the `dira.app` you just moved and press `Settings` at the far right of the header. Look at
the top line of `Authentication` › `claude`. If the engine is installed, `claude CLI —` is
followed by the path the app found. If it is not, the line reads
`No claude CLI here — workers can't start a session`.

Once you have installed the engine, quit the app, open it again, and look at the same line. The
list of paths the app searches for programs is decided once, at launch. When that line has
turned into a path, you are ready.

While a worker holds a ticket and runs this engine, macOS may ask you for permission or for
keychain access. The name in the dialog shows up as a number (`2.1.222`, say) rather than dira,
because the worker is running exactly the CLI engine you just configured. Nothing unfamiliar
has appeared. The engine itself needs that dialog, so go ahead and allow it.

`python3` and `bash` already ship with macOS. The engine itself uses nothing but the standard
library of those two. The `apm` command that installs persona and protocol packages is something
dira installs on its own when it needs it (§Installing packages on a new machine below).

## Updates

The app checks for a new version once when it starts and every hour after that. When one is
out, it downloads it on its own and shows an `Update downloaded` box. Press `Restart now` and
the app comes back up on the new version. What changed in each version is on the
[releases page](https://github.com/proofer-tech/dira/releases).

If a worker is running a session when you press `Restart now`, the app asks once more:
`Something is still running. Restart anyway?` Unless it is urgent, press `Cancel` and restart
after the work finishes.

To turn off the automatic check, click the dira icon in the menu bar and uncheck
`자동 업데이트` (Auto update). Click the same item again to turn it back on.

## Moving from the old app

The dira desktop app used to be built with Electron and is now a new app built with Tauri. The
screens and features are the same. The old app's auto-update does not carry over to the new app,
though, so you have to download and install it by hand once.

The last version of the old app shows a notification titled `dira 새 앱` (dira new app) once,
the first time it starts. Click it, or open the
[latest release](https://github.com/proofer-tech/dira/releases/latest) yourself, and download the
`.dmg`. Then:

1. Quit the old app: click the dira icon in the menu bar and choose `종료` (Quit).
2. Open the `.dmg` and drag `dira.app` into `Applications`. When Finder says an item with the
   same name already exists, choose `Replace`.
3. Open `dira.app` from `Applications`.

You do not need to move any settings or data. The new app uses the same folders as the old one
(`~/Library/Application Support/dira` and `~/.config/dira`) in the same format. Your registered
projects, window layout, project environment variables and worker cron entries all carry over.
The queue (`<project>/.dira`) lives outside the app, so it never changed in the first place.

### The keychain prompt from the new app

If you saved project environment variables in the old app, macOS shows a keychain access prompt
the first time the new app reads them. Instead of dira, the prompt names `security`, along with
the item name `dira Safe Storage`.

Nothing strange is running. The variable values are stored encrypted on disk, and the key that
decrypts them sits in the `dira Safe Storage` item of your login keychain. The old app created
that item. The new app reads the same item with the `security` command that ships with macOS, so
macOS asks for permission the first time.

Enter your Mac login password and choose `Always Allow`, and it will not ask again. If you
choose `Allow`, it asks again every time the app starts. If you choose `Deny`, the new app cannot
decrypt the saved values. The values are not deleted; the same prompt appears the next time the
new app tries to read them, and you can allow it then.

If you never used the old app, or never saved environment variables in it, this prompt does not
appear.

## Installing packages on a new machine

Personas, squads and protocols live as packages under `.dira/team/` inside the queue folder, and
which ones at which version is pinned by `.dira/team/apm.yml` and `.dira/team/apm.lock.yaml`. The
whole of `.dira` is gitignored, so this folder is never committed to the project repository.
Operational information is kept apart from the project's code. That also means cloning the
repository on a new machine does not bring the team folder along.

This folder used to sit in the project repository as `dira-team/`, and it was committed. For such a
project, the `0003-team-into-queue` migration moves the old `dira-team/` to `.dira/team/` during an
update and makes one commit that removes the committed `dira-team/` from the repository. It does not
push; do that yourself ([The screen blurs after an update](#the-screen-blurs-after-an-update)).

If you brought the queue folder over from another machine or deleted `.dira/team/apm_modules/`,
install the packages once. It is one command.

```bash
cd ~/Library/Application\ Support/dira/engine     # the engine inside the app; with the repo, your clone
python3 dira_apm.py install <project root>
```

`<project root>` is the repository folder that contains `.dira`, not the `.dira` folder itself. With
the app you will rarely type this yourself: before claiming a ticket, a worker checks the install
and, if it differs from the lock, installs once on its own. The command does four things.

1. If there is no `apm` command yet, it installs one first. The version is the one line in the
   engine's `apm-version` file (`0.33.0` today), and the place is `~/.config/dira/tools/apm/<version>/`.
   With `uv` it installs through `uv`; without it, it makes a virtual environment there with a
   `python3.x` of 3.10 or later. An `apm` you put on your own PATH is not used.
2. It installs from the lock, at the repository root if there is an `apm.yml` there, and in
   `.dira/team/` if there is a `.dira/team/apm.yml`.
3. It checks the result (`check`).
4. It rewrites the queue's `.dira/protocols/`
   ([Protocols](/docs/protocols#the-source-of-truth-is-a-package-dira-protocols-is-generated)).

If the last lines show no error, you are done. To only look at the current state, put `check` where
`install` is. It installs nothing, prints one line per mismatch, and exits with rc 1 if there is any.

With neither `uv` nor a `python3.x` of 3.10 or later, it stops with
`apm 설치 실패: uv도 python3.10 이상도 없다` (apm install failed: no uv and no python3.10 or later).
The `python3` that ships with macOS is 3.9 and does not count. Install `uv` and run it again.

## `Stalled: Package install differs from the lock`

Before a worker claims a ticket, it checks that the project's packages match the lock. If they do
not, it tries one install from the lock; if they still differ, it claims no ticket in that
project. That is when `Stalled: Package install differs from the lock` and a one-line detail attach
after the `Next dispatch` clock in the status bar at the bottom of the screen. The project's
`runner.log` gets this line.

```text
SKIP apm 설치 상태가 lock과 다르다 - <one-line detail>
```

It tries the install only once per lock, so this does not clear by itself.

1. Run the command from §Installing packages on a new machine above, as is. That fixes most
   cases, and the worker claims tickets again on the next tick.
2. If the same line stays, read the lines `check` printed. Each starts with one of these four.
   - `스킬 이름 충돌: <skill> <- <package>, <package>` (skill name clash) - two packages ship a
     skill by the same name. Drop it from one, or rename it.
   - `페르소나 <name>: skills.md의 <skill>가 패키지 폐포에 없다` (not in the package closure) - that
     skill is installed by another package but not by this persona package or its dependencies. Put
     it in the persona package's `.apm/skills/`, add the package that has it as a dependency, or
     delete that line from `skills.md`.
   - `apm_modules 사본이 원본과 다르다: <package>` or `원본 없음: <package>` (copy differs from the
     source, source missing) - a local package was edited or moved and not installed again. Run the
     command in 1 again.
   - `team: apm audit rc 1: ...` - the installed files differ from the lock. Often someone
     changed `.dira/team/apm.yml` and did not write a new lock, so check `.dira/team/apm.lock.yaml`.
     If the dependency change is intended, run `~/.config/dira/tools/apm/<version>/bin/apm install`
     in that folder to write a new lock. There is nothing to commit.
3. After fixing, run the command in 1 once more.

To keep the worker from trying an install, as in tests, set the environment variable
`DIRA_APM_NO_INSTALL=1` ([Worker environment variables](/docs/ref-env#machine-local-state)). How
this ranks against other stall reasons is in the table in [Troubleshooting](/docs/troubleshooting).

## The screen blurs after an update

> As of 2026-10-16 this screen is still being built. The `migrate.py` commands below already work.

Some updates change the file format inside your project folders. When that happens, the whole
screen blurs the next time you open the app, and an `Updating dira` window sits on top. Nothing
is broken. dira is moving each registered project to the new format one at a time, and the window
closes by itself when it is done. Leave it alone until then. While it runs, no worker in any
project picks up a new ticket.

The window has one row per project. A grey dot means the project is waiting its turn, a spinner
shows the item being applied right now, and a check mark means it is done. If a row says
`Waiting for {n} running sessions to finish`, that project still has sessions running. dira does
not cut them off; it waits for them to end and then moves the project. After 20 minutes two buttons
appear. Press `Wait 20 more minutes` if the sessions look close to done, or `Skip this project` to
deal with it later.

**If a row fails**, it shows a one-line cause, the log path and the backup path. The failed project
has already been put back the way it was before, and the other projects carry on. If the cause is
something you can fix (a full disk, say), fix it and press `Retry`. If you cannot tell what went
wrong, or do not want to spend the time now, press `Skip this project`. A skipped project's row
reads `Skipped - this project will not dispatch`, and nobody picks up its tickets until you apply it.
The other projects run as usual.

**Backups** stay in each project under
`<project>/.dira/migrations/backup/<item ID>/<time>/`. The files from before the change are there
as they were, not zipped, at the same paths they had inside the project. dira never deletes this
folder, so remove it yourself once you no longer need it. What was done is written one line at a
time, with timestamps, in `<project>/.dira/migrations/migrate.log`.

**To apply a skipped project later**, run the following in a terminal. The engine inside the app
lives in `~/Library/Application Support/dira/engine/`. `<root>` is that project's `.dira` folder.

```bash
cd ~/Library/Application\ Support/dira/engine
python3 migrate.py list --root <root>                # find the item IDs left as skipped
python3 migrate.py apply --root <root> --id <item ID>  # apply that item
```

If several items were skipped, run it once per ID. `apply` without `--id` leaves skipped items as
they are. Once every remaining item is applied, that project dispatches again. The full command
list is in [CLI](/docs/ref-cli#migrate-py-project-migration).

## Removing dira

Move `dira.app` in the `Applications` folder to the Trash. You do not need to empty the Trash. Once the app has been missing for 10 minutes, dira removes the lines it put in your crontab and shuts down the daemon (sweep) that started workers in the background. This check runs every minute, so cleanup actually happens between 10 and 12 minutes after you discard the app. Sessions that are already running are not cut off. They are left to finish.

There is a reason for waiting 10 minutes instead of cleaning up immediately: it keeps dira from mistaking a few seconds of an auto-update swapping the app, or the time you spend moving the app to another folder, for a deletion. For the same reason, if there is even one copy of `dira.app` outside the Trash, dira treats the app as still installed.

Check in a terminal whether cleanup has finished. If both commands print nothing, it is done.

```bash
crontab -l | grep -E 'dira-worker|dispatch\.py" sweep|mcp/keepalive\.sh'
pgrep -fl 'dispatch\.py sweep'
```

### Cleaning up right away without waiting 10 minutes

Move the app to the Trash, then delete the engine folder the app extracted. A missing engine is not waited out: the next check cleans it up immediately, so it finishes within 1 minute. Run the check commands above after 1 minute.

```bash
rm -rf ~/Library/Application\ Support/dira/engine
```

If you were running the app straight from the DMG window, dira does not judge the app as deleted. Use this method to clean up in that case too.

### What stays after you delete it

dira does not delete the work people made or the settings used when you reinstall. Three things remain.

| Path | What it holds |
|---|---|
| `<project>/.dira/` | The queue. Tickets, team packages, worker files, and the workers' git worktrees (`.dira/worktrees/`) |
| `~/Library/Application Support/dira` | The engine the app extracted (`engine/`), window layout, screen cache |
| `~/.config/dira` | The list of registered projects, login tokens, app settings, tools such as `apm`, and the uninstall cleanup record |

If you will not use dira again, delete them yourself. **Always delete `~/.config/dira` last, after the check commands above print nothing.** The script that cleans up the cron lines lives inside this folder, so if you delete it first, dira's cron lines are left behind.

```bash
rm -rf <project>/.dira                           # the ticket history disappears with it
git -C <project> worktree prune                  # clean up git's record of the deleted worktrees
rm -rf ~/Library/Application\ Support/dira
rm -rf ~/.config/dira                            # only after you confirm cleanup has finished
```

Worker branches (`wt/<worker>`) stay in the project repository. Delete them with `git branch -D` if you do not need them. dira does not touch cron lines set by other programs.

### If you reinstall

Reinstalling and opening `dira.app` brings worker registration back. When dira cleans up, it writes the crontab lines it removed, unchanged, to `~/.config/dira/run/uninstalled.crontab`. When the app starts, it re-adds only the lines from this file that are not in the current crontab, and renames the file to `uninstalled.crontab.restored-<time>`. If you did not delete the queue, each worker picks up tickets again in the same project it had before the removal.

If you deleted `~/.config/dira` as well, this record is gone too, so you must register the workers again from scratch.

## Running the engine without the app

For when you do not need the screen, or you are running on Linux. This route clones the repo
directly.

```bash
git clone https://github.com/proofer-tech/dira.git ~/Projects/dira
```

Writing the worker file by hand and putting it on cron is in the appendix,
[Running the engine alone](/docs/cron). Using the app alongside it is fine. The app carries its
own copy of the engine inside the bundle. As long as both are looking at the same queue root
(`<project>/.dira`), they can tend one project without ever knowing about each other.

Next is [Create your first project](/docs/first-ticket).
