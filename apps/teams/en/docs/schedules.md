---
title: "Commands: one trigger, then a chain of actions"
description: "A command is one trigger followed by shell and agent prompt actions. Run it by hand, at set times, or whenever a ticket is created or done."
---
# Commands

A command is a named flow. At the top sits one **trigger**, and under it one or more **actions**
follow. The trigger decides when it runs; the actions decide what it does. A shell command such as
`pnpm test` is an action, and so is a prompt for the agent.

There are three triggers.

| Trigger | When it runs |
|---|---|
| `Manual` | Only when you press `Run` |
| `Schedule` | At the times you set |
| `Ticket event` | When a ticket appears in the queue, or a ticket is done |

Whatever the trigger, pressing `Run` starts the command right away. Before you give it a trigger,
run it by hand once to check the actions work.

Each command is one file at `<project>/.dira/commands/<id>.sh`. Run it yourself with `bash` outside
the app and the actions run in the same order.

> As of 2026-12-14, two sections of this page are ahead of the screen. In
> [Seeing which action failed](#seeing-which-action-failed), the per-card `Succeeded`, `Failed` and
> `Didn't run` marks and the ticket hash and title on the trigger card don't show yet. For now, go by
> the exit code and the last 200 lines of output under `Last scheduled run`. The limit in
> [More than 30 runs in an hour halts it](#more-than-30-runs-in-an-hour-halts-it) already applies,
> but the halt line and the `Turn back on` button are not there yet, so **a halted command silently
> stops running.** To turn it back on today, delete the command and make it again with the same
> content. The rest of the page matches the screen as it is today.

## Making one

Commands live on home. If you are on another screen, press the logo at the left end of the header.
Six icons sit in a row at the top of the left-hand panel, and the second from the left is
`Commands` (`⌘2`). The icons carry no names, so hover over one if you are not sure: the name comes
up as a tooltip. Press it and the lower half of the panel becomes the command list.

If you have not asked anything yet on this project's home, the first screen is onboarding and the
left-hand panel is not there. Ask anything once and the panel appears.

1. Press `New command` to the right of the heading on that lower half. The `Create` button at the
   bottom right has the same item. A wide editor opens.
2. Write a `Name` at the top. The list and the terminal tab title show it. Pause while typing and
   the app fills in actions from the name ([Drafting from the name](#drafting-from-the-name)).
3. On the left is a column of cards. The top one is the trigger card, `Manual` to begin with. Under
   it are the action cards, one `Command` to begin with. Press a card and its settings open on the
   right. When the editor first opens, the trigger card is selected.
4. With the trigger card selected, pick a trigger under `Kind` on the right. The fields for that
   kind appear below it ([Triggers](#triggers)).
5. Press an action card and write the work in the field on the right. For another action, press
   `+ Action` at the end of the column. The `+` in the middle of the line between two cards inserts
   one right there. Drag an action card to reorder it, or use `Move up`, `Move down` and
   `Remove step` on the right.
6. If you need to, press the variable names under `Environment variables` that this command should
   get ([Environment variables](#environment-variables)).
7. Press `Create`. It only works once there is a name, no action is empty and the trigger settings
   hold up. Pick `Schedule` and leave the time empty, for instance, and a red dot appears on the
   trigger card and `Create` stays disabled.

There is always exactly one trigger card, so it cannot be removed. To drop the trigger, switch it to
`Manual`.

The row shows up in the list at once. The top line is the name; the bottom line sums up the trigger.
For `Schedule` it is the next run time, for `Ticket event` the event and persona, as in
`Ticket event: Done (qa)`, and for `Manual` just that name.

### Drafting from the name

Pause for about a second while typing in `Name` and `Drafting steps...` appears. A few seconds later
the actions and environment variables are filled in, and a line such as `Draft by haiku` says which
model wrote them. What it fills in is a draft, so edit it as you like. No file exists until you
press `Create`.

- To write the actions, it looks at the scripts in the project root's `package.json` first. If a
  script fits the name, it uses that script instead of making up a command.
- It picks environment variables only from the names registered for this project.
- The trigger becomes `Schedule` only when the name says a time or a repetition. `daily build at 9`
  gets one; `build` stays `Manual`. The draft never picks `Ticket event`.
- Change the name and it drafts again. **It never overwrites a field you touched.** If you edited an
  action, the actions stay; if you pressed an environment variable name, the variables stay; if you
  touched the trigger, the trigger stays. Close the editor and open it again and those marks are
  cleared.
- `Regenerate` drafts once more with the same name, still leaving touched fields alone. It is
  disabled while the name is empty or a draft is being made.
- The editor opened by `Edit` does not draft.

If it can't make a draft you see `Could not draft this. Fill it in by hand.` and the fields stay as
they were. The same line appears when this Mac has no engine to use, when the model does not answer
within 12 seconds, and when the answer is not shaped like a command. How to connect an engine is in
[Authentication](/docs/auth).

You don't pick the model. The app takes the first engine it can use on this Mac in the order
`claude`, `codex`, `agy`, `grok`, and uses that engine's smallest model. With `claude` that is
`haiku`. One draft is one model call.

The model gets three things: the command name, the names and commands of the `package.json`
scripts, and the names of the registered environment variables. **Environment variable values are
never sent.** The drafting code does not read them.

### Asking the home chat

Type something like `make a command that shows git status` on home, and the agent writes the
command file. **Put the surface name, command, in what you ask.** With every question the home chat
gets the names of the six left-hand surfaces and where each surface keeps its items. So when you say
command, it does not write a separate shell script: it writes `.dira/commands/<id>.sh` in the same
shape as [the file](#the-file). The app hands it a fresh id for that turn, so it does not overwrite
an existing command.

Changing a command works the same way. The home chat gets the ids and names of up to 20 existing
commands, so call one by name: `change the first action of the dev command to pnpm install`. It
deletes a command only when you told it to in that same turn.

When the answer is done, open the `Commands` surface and the new name is in the list. If you were
already on `Commands`, go to another surface and come back: the list is read again only then.

- The command template the agent gets has no trigger line, so a command made by the home chat is
  `Manual`. To change the trigger, pick the command in the list and use `Edit`.
- Ask for environment variables and it writes only their names on the `# env:` line, never values.
- If the row carries a `Not editable` badge, the file the agent wrote does not match
  [the file](#the-file) format. Only `Run` and `Delete command` work on it, so ask the home chat to
  write it again in the command format.

## Triggers

### Manual

Nothing to set. It runs only when you press `Run`. Every new command starts with this trigger.

### Schedule

Pick `Schedule` and the `Repeat` and `Time` fields appear, with `cron` selected under `Repeat`. The
cron field is empty, showing only the grey hint `0 9 * * 1`. Unless you mean to write the five
fields yourself, switch to `Once`, `Daily`, `Weekly` or `Monthly`.

**It runs only while this app is open.** Set a time and close the app and nothing happens at that
time.

| `Repeat` | `Time` field | When it runs |
|---|---|---|
| `Once` | Date and time in one field | Once at that time, then done |
| `Daily` | One time | Every day at that time |
| `Weekly` | One weekday and a time | That weekday at that time |
| `Monthly` | A day from 1 to 28 and a time | That day at that time |
| `cron` | You write the five fields | Every minute that matches the string |

- `Monthly` goes up to the 28th. Some months have no 29th to 31st. The screen says so in a line
  under the field. There is no `last day` value.
- Times are read in this computer's time zone. There is no field for picking a time zone.
- With any of the first four, you don't see a cron string. The screen writes it for you.
- There is no `every 30 minutes` option. Write such a period in the `cron` field, as `*/30 * * * *`.

#### The `cron` field

Write five fields separated by spaces: minute, hour, day, month, weekday.

| Field | Values |
|---|---|
| Minute | `0` to `59` |
| Hour | `0` to `23` |
| Day | `1` to `31` |
| Month | `1` to `12` |
| Weekday | `0` to `6`. `0` is Sunday |

A field takes `*` (all), a single integer, a range `1-5`, or a step such as `*/10` or `9-18/2`, and
you can join these with `,` as in `1,3,5`.

- `*/10 9-18 * * 1-5` - every 10 minutes from 9 to 18 on weekdays
- `0 9 * * 1,3,5` - 9 o'clock on Monday, Wednesday and Friday
- `30 2 1 * *` - 2:30 on the 1st of every month

Four things are not accepted: names such as `MON` or `JAN`, macros such as `@daily`, a sixth field
for seconds, and weekday `7`. The app checks every 15 seconds, so nothing shorter than a minute can
be set.

**If you put numbers in both day and weekday, it runs only on days that match both.** `0 9 13 * 5`
is 9 o'clock on a Friday the 13th. crontab runs when either one matches; this does not.

Type a value and a line appears under the field. If the syntax is right it tells you when the next
run is; if not, it tells you what is wrong. While it is wrong, `Create` stays disabled. If the
syntax is right but no run falls within the next 31 days (`0 9 30 2 *`), it says so. You can still
create it, but the list shows `No next run`.

#### When a schedule runs

- The app checks every 15 seconds and runs commands whose time has passed. The same file runs as
  when you press `Run`, only without a terminal. This is a different setup from the automatic runs
  that call workers ([Running the engine alone](/docs/cron)), so no cron line is added.
- **A run missed while the app was closed happens once, late, when you open the app.** Close it for
  three days with a 9 o'clock daily command and you still get one run. Time the Mac spends asleep
  counts as the app being closed.
- Runs more than 31 days old never happen. A `Once` whose time is that far past stays in the list
  with `past` at the end of its bottom line.
- **If the previous run is still going, this one is skipped.** Schedule a command that never ends
  and it will not run again after the first time.

### Ticket event

Pick `Ticket event` and the `Event` and `Persona` fields appear. `Event` starts at `Done`.

- `Created` runs when a ticket file with a hash the app has not seen before appears in the queue.
  Its state does not matter: waiting or in progress, it counts.
- `Done` runs when a ticket becomes `<hash>.done.md`.
- `Persona` starts at `Any`. Pick `qa` and only tickets with `persona: qa` count. You can pick one.

The app reads the queue's `tickets/` every 15 seconds to find new events, so the command may start
up to about 15 seconds after the ticket is done. Like a schedule, it runs only while this app is
open.

- Only tickets after you set the trigger count. It does not replay hundreds of tickets that
  were already done. Change the trigger settings and save, and it counts from that moment again.
- One command runs one at a time. If three tickets finish together, they run one by one, oldest
  first, one every 15 seconds; if the previous run is still going, the next waits for a later
  check. No event is skipped. That is where it differs from a schedule, which drops a run when
  the previous one is still going.

#### More than 30 runs in an hour halts it

If a command creates a ticket and that ticket wakes the same command, it runs forever. To stop that,
a command runs at most 30 times an hour from `Ticket event`. When its 31st run comes up, the app
does not start it and halts the trigger instead. The right-hand pane shows a line,
`Halted - more than 30 runs in an hour`, and a `Turn back on` button.

1. First find out why it ran so often. If an action is creating tickets, leave those out with the
   `Persona` filter or change the action.
2. Press `Turn back on`. It counts again from that moment. **Events from while it was halted are
   not run.**

`Run` still works while it is halted. The limit applies only to `Ticket event`, never to `Schedule`.

### Triggers the app does not know

If a file names a kind this version does not have, such as `# trigger: webhook ...`, the trigger card
reads `Unknown trigger webhook`. That command never runs on its own, but `Run` and `Edit` work. As
long as you don't change the trigger in the editor, the line stays exactly as written.

## Actions

Actions run in order from the top. **If an action fails, the later actions don't run.** It is the
same as `a && b && c` in a shell. Make the first action `false` and the second never starts, and the
command as a whole ends with a non-zero exit code.

Select an action card and pick one of two under `Kind` on the right.

- A **`Command`** action is a shell command exactly as you wrote it. Several lines are fine. It runs
  from the project root.
- A **`Prompt`** action goes to the agent as a single `claude -p`. The answer is printed and the
  action ends. There is no follow-up conversation, so put everything you want done into that one
  prompt. There is no field for picking a persona.

A command that never ends on its own, such as `pnpm run dev`, holds up every action after it until
it exits. Put such commands last.

There is no field for passing values from one action to the next. All actions run in the same
shell process, so an earlier action can write a file and a later one can read it.

## Values the trigger passes in

When the app runs a command, by hand or from a trigger, it sets these environment variables. Use
them in a `Command` action as they are, as in `"$DIRA_TICKET"`.

| Variable | Set by | Value |
|---|---|---|
| `DIRA_TRIGGER` | All | One of `manual`, `schedule`, `ticket` |
| `DIRA_COMMAND_ID` | All | This command's 8-digit id |
| `DIRA_TRIGGER_DUE` | `Schedule` | The time this run was due (ISO 8601) |
| `DIRA_TICKET` | `Ticket event` | The ticket's 8-digit hash |
| `DIRA_TICKET_EVENT` | `Ticket event` | `created` or `done` |
| `DIRA_TICKET_TITLE` | `Ticket event` | The ticket's `title:` |
| `DIRA_TICKET_PERSONA` | `Ticket event` | The ticket's `persona:` |

For example, put this in a `Command` action under a `Done` trigger and the finished ticket's commits
end up in the log.

```bash
echo "$DIRA_TICKET $DIRA_TICKET_EVENT: $DIRA_TICKET_TITLE"
git log --oneline --grep "Ticket: $DIRA_TICKET"
```

- When you press `Run`, `DIRA_TRIGGER` is `manual` and the ticket values are not set. To try a
  `Ticket event` command by hand, write `"${DIRA_TICKET:-}"` so it copes with an empty value. The
  file starts with `set -u`, so reading a variable that is not set fails that action.
- A `Prompt` action does not need the variables. When it runs from `Ticket event`, the app puts one
  line naming the ticket's hash, event and title, plus an empty line, in front of the prompt, so the
  agent knows which ticket it was called for. `Manual` and `Schedule` add no such line.
- Run the file yourself with `bash` in a terminal and none of these variables are set.

## Environment variables

The names under `Environment variables` at the top of the editor are the ones registered for this
project. If there are none, you see `No environment variables yet. Add them under project
environment variables in settings.` Register them in settings first, then open the editor again.

- **The file holds only the names.** At run time, only the variables you picked go into that
  process. The ones you did not pick stay out.
- The values never show on screen. If a command prints one, the terminal shows `***` instead.

## Running it

Press `Run` at the top of the right-hand pane. The left-hand panel switches to `Terminal`, and a new
terminal tab opens with the command's name as its title. The command file runs in that tab and you
see its output as it comes. `Run` works whatever the trigger is.

- A command that does not end, such as `pnpm run dev`, keeps running in that tab. **Close the tab
  and the process ends with it.**
- When the command finishes the tab stays, back at a shell prompt. Close it once you have read the
  output.
- Up to 8 terminals can be open at once. With 8 already open you get `Couldn't run the command` and
  `Up to 8 terminals can be open at once.` Close a terminal tab you are not using and press `Run`
  again.
- Reloading the browser does not keep the terminal tab's shell. That is covered in
  [Terminal, files, and source control](/docs/ide).

## Seeing which action failed

Pick a command in the list and the right-hand pane shows the same column of cards as the editor,
read-only. Once a trigger has run the command, each card carries the result of that last run.

- The trigger card shows `Fired` and the time, and for `Ticket event` also which ticket it was (hash
  and title).
- Each action card shows `Succeeded`, `Failed` or `Didn't run`. **The card marked `Failed` is where
  it stopped.** The cards before it are `Succeeded`, and the ones after it never started, so they
  are `Didn't run`.
- Below the cards, `Last scheduled run` shows the run time and `Exit code` on one line, with the last
  200 lines of output under it. The error from the failed action is usually at the end of that
  output.
- While it is still running the exit code reads `Running`. The screen reads this part again every 5
  seconds.

This shows runs started by a trigger only. What you ran with `Run` is only in that terminal tab.

- The output is in `.dira/commands/<id>.log` and each run overwrites it. Earlier runs' output is not
  kept.
- No notification says a run has finished, and a failed run is not retried. Fix it, check it with
  `Run`, and wait for the next scheduled time or the next event.

## Editing and deleting

Press `Edit` and the same editor opens, filled with the current values. Change them and press
`Save`.

Press `Delete command` and you get `This deletes the command` with its name. Press `Delete` and the
script file and its last log are removed together. There is no on/off switch, so to pause just the
trigger, switch it to `Manual` in `Edit` and save.

## The file

One command is one `.dira/commands/<id>.sh`. The `id` is 8 hex digits and the file is executable.
Pick the `Done` event with persona `qa` and two `Command` actions, and you get roughly this:

```bash
#!/usr/bin/env bash
# dira-command: 1
# name: after QA
# trigger: ticket done persona=qa
set -euo pipefail
cd "$(dirname "$0")/../.."
# step: shell
[ -z "${DIRA_STEP_LOG:-}" ] || echo 1 >>"$DIRA_STEP_LOG"
echo "$DIRA_TICKET"
# step: shell
[ -z "${DIRA_STEP_LOG:-}" ] || echo 2 >>"$DIRA_STEP_LOG"
git log --oneline --grep "Ticket: $DIRA_TICKET"
```

- The trigger is one `# trigger:` line in the header. `Schedule` is `# trigger: schedule <time>`, and
  `Ticket event` is `# trigger: ticket done` or `# trigger: ticket created persona=qa`. `Manual`
  writes no such line.
- If you picked environment variables, a `# env: A,B` line follows the name. A `Prompt` action
  becomes a block starting with `claude -p "${DIRA_TRIGGER_CONTEXT:-}$(cat <<'DIRA_PROMPT'`.
- The `DIRA_STEP_LOG` line right under each `# step:` is how the app counts how far the actions got.
  Outside the app the variable is empty and the line does nothing. The editor does not show it.
- A file with an older `# schedule: <time>` line is read as the same schedule. Save it from the app
  and it becomes `# trigger: schedule <time>`.
- The list reads this directory again every time you open the `Commands` surface. If you changed a
  file in an editor, go to another surface and come back. Lines you added by hand stay when the app
  saves the file again.
- A file without the `# dira-command: 1` line still shows in the list as long as it is named
  `<8 hex digits>.sh`. It carries a `Not editable` badge and only `Run` and `Delete command` work.
- It is under `.dira/`, so it does not go into git.
- The last run's time and exit code, when the trigger was set, and the halt record are not in the
  file but in this Mac's `~/.config/dira/home-sessions.json`. Open the same queue on another
  computer and you see the command files, but not that record.

## Old schedules became commands

Schedules made before commands existed are moved to commands once, the first time the app starts.
Each schedule becomes a command with a `Schedule` trigger, a single `Prompt` action and the same
time. Its name is the first line of the original prompt. Starting the app again does not move them
twice.

- The persona you had picked for a schedule is not carried over. `Prompt` actions have no persona
  field.
- From then on a run is kept in the command's `Last scheduled run`, not in a conversation thread.
  The rows that opened the old runs' conversations are gone from the list.

## What it cannot do

- Nothing from outside can start one. There is no webhook trigger. The app has no listening port,
  so there is no way to run a command from Slack. Webhooks only go out
  ([Sending Awaiting answer somewhere else](/docs/webhook)).
- There are no branch (if), parallel or loop nodes. Actions follow one another in a single line from
  top to bottom.
- It does not wake workers. `Ticket event` runs a command when it sees a ticket created or done; it
  is not a way to schedule ticket dispatch.
- There is no action that creates a ticket.
- It only writes `.sh` scripts. There is no Windows script.
- You can't see several projects' commands on one screen. Each project has its own home.

Next is [Sending Awaiting answer somewhere else](/docs/webhook).
