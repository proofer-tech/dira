---
title: "Work with colleagues: hosting and shared workers"
description: "Open your dira project to a colleague or lend them your worker. Hosting and shared workers let two machines work together with no server of their own."
---
# Working with colleagues

> If Settings has no `Hosting` section when you pick a project node, or the head of the workers screen
> has no `Share a worker` button, your version does not include this feature yet. Update the app, then follow this chapter.

To work with colleagues, either open your project to them (hosting) or lend your worker to their
project (a shared worker). In both cases each person's own computer does the work; there is no
server. `dira.im` only relays requests and responses between the two computers.

This chapter calls the three people by these names.

- **Host**: the person who has the project and the queue. The host picks the projects to open to guests, adds shared workers, and merges the results.
- **Guest**: a person the host approved. A guest comes in with just a browser and does not need to install dira.
- **Worker owner**: the person who lends their own worker to the host's project. The host's tickets run on this person's computer.

Before you start, read [What you can see and what runs](#what-you-can-see-and-what-runs). In either
direction, a ticket the other person made can run as a command without confirmation, and dira does
not isolate that run.

## Hosting

### Opening a project and sending the link

Hosting is opened separately for each project. A guest gets into only the projects the host has
opened, and a project that is not open has no guest link.

In the project list, press the gear on the row of the project you want to show guests. `Settings`
opens with that project node already selected. In the `Hosting` section under the `Name` section,
switch on `Open this project`.

If this computer has no tunnel yet, the app uses `dira tunnel app` to open one public address to the
app that is running now (default port 7331), and registers it so the tunnel comes back up when the
app restarts. While the tunnel is coming up, the section shows
`Opening the connection. The address appears in a moment`. Once the address appears, this project's
guest link and a copy button show up in that spot.

```
https://<tunnel ID>.dira.im/p/<project>
```

A link copied in an earlier version either has `/t/<tunnel ID>` after `dira.proofer.tech` or starts
with `<tunnel ID>.dira.proofer.tech`. These old links still open. After you update the app, though,
the `Hosting` section shows a link at `dira.im`, and a guest who comes in through the new link for the first
time needs approval once more. The browser keeps the approval separately for each address, so an
approval given at the old address does not carry over to the new one. Send the guest the new link,
and when they come in, approve them again as in [Approving a guest](#approving-a-guest).

Send this link to the colleague you want to bring in. A guest can see only the one project named in
the link. To show another project too, open it separately in that project's `Hosting` section and
send that link separately.

Right after the app is updated, every project is closed. This is true even if you had hosting on in
an earlier version. A guest you already approved comes in without approval when you reopen that
project.

### Seeing the open projects at a glance

The common `Hosting` node in the Settings tree has no switch. It lists only the projects that are open
right now, one line each, and every line has the name, the number of guests, a copy-link button, and
a `Manage` button. `Manage` takes you to the `Hosting` section of that project node. If no project is
open, it shows `No project is open`.

Use this list when you want to check what is open to the outside. You do not open or close projects
here; you do that on each project node.

Even without opening Settings, you can tell whether a project is open from the status bar at the bottom
of the project screen. If `Open this project` is on for that project, a globe icon and `Sharing` appear
at the left end of the status bar. If the connection is not ready yet, it shows `Sharing - connecting`,
and during that time a guest who opens the link cannot get in. Hover over the indicator and the first
line of the tooltip shows `n approved guests` and the second line shows the guest link. While
connecting, the second line reads `Opening the connection. The address will appear shortly` instead of
the link. You cannot click this indicator, so to close the project, go to its node in Settings. The
guest's own status bar does not show this indicator.

### Approving a guest

The first time a guest opens the link, a login screen appears. When the guest types a name of 1 to 40
characters in the `Name` field, a confirmation code appears on the screen.

At the same moment a system notification appears in the host's app. **Click the notification and the
dira window comes to the front with the notification bell open.** The card is under
`Connection requests (<n>)` at the top of the bell. If you missed the notification, open the bell at
the right of the header yourself.

```
Guest access request - <name> (<confirmation code>)
```

The same card is also in the `Hosting` section of that project, and handling it on either side gives
the same result ([the notification bell](/docs/screens#connection-requests-are-handled-inside-the-bell)).

Ask the guest for the confirmation code on their screen and check that it matches the card. The name
is a value the guest types on their own, so dira has no way to confirm it is real. A matching code is
what shows that the person you are messaging right now is the right one. If the name is wrong, fix it
on the card and then approve.

Pick one scope on the card and press `Approve`. If you do not recognize the request, press `Deny`. A request for a project that is closed does not
get a card; the app denies it right away. The guest screen shows `Denied.`.

| Scope | What the guest can do |
|---|---|
| `View` (default) | See that project's board, ticket details, epics, squads and personas, workers, protocols, ontology, and the list of environment variable names. Cannot change anything |
| `Participate` | Everything in `View`, plus creating and editing tickets, answering questions, barging in on a running session, and dispatching by picking a worker |

There is no scope that lets a guest create tickets but not run them. Once a ticket exists, the host's
workers pick it up on their own. If you choose `Participate`, the card shows this warning.

> Tickets this person creates run as commands on this computer's workers without confirmation. Only approve people you trust.

Whatever the scope, some things never open to a guest: other projects, every Settings screen (tokens,
authentication, MCP, hosting, Vercel), writing environment variables, registering, removing, and
renaming projects, writing persona, protocol, and ontology files, the home conversation, git
operations, and adding or merging remote workers. When a guest opens one of these screens, a single
page appears saying `This page is for the host only`.

### What the guest sees

The guest screen is the same as the host's app screen. The differences are these.

- The sidebar holds only that one project, and has no way into switching projects, Settings, or the home conversation.
- A band reading `<host name>'s project - Guest (View)` or `Guest (Participate)` sits at the head.
- The screen refreshes every 15 seconds. It is normal for it to change later than the host's screen.
- A ticket the guest creates carries one line, `guest: <name>`, in its frontmatter, so it records who made it.

If the host's computer or app is off, the guest screen shows a single page, `The host is offline`,
and tries to connect again every 60 seconds. Once the host is back on, the guest has nothing to do.

### Managing and removing guests

Guests are managed for each project separately. The `Hosting` section of a project node lists only
that project's guests, and each line has the name, scope, last-used time, and `Remove`. If there are
no guests, it shows `No guests yet`.

On that line you change the scope between `View` and `Participate`. Pressing `Remove` deletes that
guest's approval record, and to come in again they must be approved from the start.

A guest's access lasts 30 days and is extended to a new 30 days every time they come in. So a guest
you approved once keeps coming in until you remove them.

### Closing, reopening, and removing

To close a project, switch off `Open this project` in that project's `Hosting` section. Closing,
reopening, and `Remove` act on guests differently, like this.

| What you do | What happens to guests | Approval record |
|---|---|---|
| Close | Every guest of that project cannot get in right away. The guest link disappears too | It stays |
| Reopen | Guests approved before the close come back in with the same scope, without approval | It is used as it was |
| `Remove` | That one guest cannot get in. The project stays open | It is deleted |

If guests remain while the project is closed, the section shows this one line.

```
While closed, these guests cannot get in. Reopen and they are back.
```

Close the project if you mean to let people back in after a short block, and press `Remove` if you do
not mean to let that person back in. If you only close, that guest comes back in along with everyone
else when you reopen the project later.

Other projects are not affected. Closing one project leaves the guests of the other open projects
coming in as before. When you close the last open project, the tunnel comes down too. But if any one
of an unused share key, a worker connection waiting for approval, or a registered shared worker
remains, the tunnel stays up. Shared workers are covered in [Sharing](#sharing) and
[Adding a shared worker](#adding-a-shared-worker) below.

If you remove a project's registration, that project closes. Even if you register the same folder
again, it comes back closed, so you have to open it again.

## Sharing

This is the procedure for the worker owner. You hand the host a link and a key, and approve when the
host adds it.

### Getting a link and a key

Press `Share a worker` at the head of the workers screen and fill in three fields.

| Field | Default | Meaning |
|---|---|---|
| Worker name | This computer's name | The name that shows in the host's worker list |
| Tool | `claude` | The engine that starts sessions. You can pick only ones installed on this computer |
| Slots | 1 | How many tickets to take at once. Pick from 1 to 4 |

When you press it, the link and the key appear one time only. The link looks like
`https://<tunnel ID>.dira.im/api/share/v1` and the key starts with `dsk_`. Once you close
the window you cannot see the key again, so send it to the host right away. A key works only once,
and it stops working after 24 hours. If the host could not add it within that time, get a new one.
A shared worker already added with an earlier address (the one with `/t/<tunnel ID>`, or one at `dira.proofer.tech`) stays connected.

This computer's tunnel stays up only while an unused key exists or at least one project is open. With
neither, the tunnel comes down by itself.

### Getting push permission on the host's git remote

A shared worker clones the git `origin` of the host's project and pushes its results to that remote
as branches. So the worker owner's git account must be able to push to the host's remote repository.
dira does not create that permission. The host has to invite the worker owner to the repository on a
remote service such as GitHub.

### Approving the connection

When the host adds the link and the key, a `Worker share request - <host name>` notification appears
on this computer. **Click the notification and the dira window comes to the front with the notification
bell open.** The card is under `Connection requests (<n>)` at the top of the bell. The same card is
also at the top of the workers screen, so you can handle it on either side. The card has the host name,
the project name, the git remote address, and this warning.

> This host's tickets, personas and protocols run as commands on this computer without confirmation.

If you know the host and the git remote address is right, press `Approve`. The app makes a copy of
the host's queue on this computer, clones the git remote, and then attaches to the host. From then on,
the host's tickets run as sessions in this computer's remote slots. This copy of the queue is not
registered with cron, and it runs only the tickets the host hands over.

## Adding a shared worker

This is the procedure for the host. You enter the link and the key you got from the worker owner.

### Adding it

First check two things. The project must have a git `origin`, and the worker owner must be able to
push to that remote. If there is no `origin`, adding fails with
`This project has no git origin. Shared workers return code through origin.`

On the workers screen, press `Add a remote worker` and enter the `Worker link` and the `Worker key`.
The window has this warning.

> The owner of this worker will see this project's tickets, personas, protocols and environment variable values. Results come back as git branches.

Press `Add`. If this computer's tunnel is off, the app turns it on and shows
`The external access tunnel is starting. Try again in a moment.` Press it again after a moment.

Once the request goes in, the window shows `Waiting for the other side to approve. Checking every 5
seconds.` When the worker owner approves, it shows `Connected.` and a new row appears in the worker
list. If they decline, it shows `The other side declined the connection.`

### The remote worker row

A shared worker looks like a local worker in the worker list, with a `Remote` badge beside the name.
The row shows the state, the ticket it holds, and `Last step`.

| State | Meaning |
|---|---|
| `Waiting to connect` | You added it, and the worker owner's side has not attached yet |
| `idle` | Attached, and holding no ticket |
| `running` | Holding a ticket, with a session running |
| `Disconnected` | The signal has dropped. The worker owner's computer is off or the connection broke |

A shared worker takes only `kind: work` tickets. `request`, `feedback`, and `tc` tickets are jobs that
touch several files, so the host's local workers take them. That is why the pm and qa workers have to
be on the host's computer.

When a shared worker's session leaves a question, a `## Question n` section is added to that ticket in
your queue. Answer it exactly as you would a local worker's question, and the shared worker receives
the answer and carries on.

If 300 seconds pass with no signal from a shared worker, the app releases the ticket it holds so
another worker can take it. `Remove` cuts that worker's connection and releases the ticket it holds.
A removed worker cannot get in from its next request on.

## Merging

Code a shared worker makes does not go straight into the host's integration branch. For each ticket
the worker makes a `shared/<worker name>/<ticket hash>` branch, commits to it, and pushes it to the
host's git remote.

When the ticket finishes, that ticket in your queue becomes `.done`, and one line with the branch
name is added under `## Result (shared worker)`. At this point the ticket looks complete, but the
code is still only on the branch in the remote.

The `Waiting to merge` list on the workers screen collects the branches not yet merged. When you press
`Merge`, the app fetches that branch in the project checkout and joins it with `git merge --no-ff`.

- If the checkout has uncommitted changes, it shows `The checkout has uncommitted changes, so nothing was merged.` and merges nothing. Clean up the changes and press it again.
- If there is a conflict, the app undoes the merge and marks that row `Conflict`. When you press `Open a merge ticket`, a developer ticket containing the branch name is created, and a worker resolves the conflict in that ticket.

If you want to look at a branch's changes yourself before merging, open that branch in
[Terminal, files, and source control](/docs/ide).

## What you can see and what runs

| Who | What they can see | What runs as that person's action |
|---|---|---|
| Guest (`View`) | That project's board, tickets, epics, squads, workers, protocols, ontology, environment variable names | Nothing |
| Guest (`Participate`) | Same as `View` | Tickets the guest creates or edits run as commands on a worker on the **host's computer** |
| Worker owner | The host project's ticket bodies, personas, protocols, environment variable values, and all the code in the git remote | The host's tickets, personas, and protocols run as commands on the **worker owner's computer** |
| Host | The branches and progress records a shared worker pushed | Only when you press Merge does that branch enter the integration branch |

### Screens that show a warning

Every screen where you make a risky approval carries a one-line warning. This chapter repeats the
same wording in the matching section.

1. The host's guest approval card, when you pick `Participate`. [Approving a guest](#approving-a-guest)
2. The host's `Add a remote worker` window. [Adding it](#adding-it)
3. The worker owner's connection approval card. [Approving the connection](#approving-the-connection)

dira does not confine a run in a container or sandbox, and it does not restrict which commands can
run. A session runs with the permissions of that computer's user, and any file that user can open, the
session can open too. The warning text is the whole of the protection, so approve in all three places
only people you trust.

### Environment variable values

A guest sees only the names of environment variables, never the values. Even a `Participate` guest
can neither read nor change a value.

A shared worker is different. Each time it takes a ticket, all of that project's environment variable
values go to the worker owner's computer. The values enter only that session's environment and are
erased when the session ends, but while the session runs they can be read on that computer. If a
project holds a secret that must not be shown to the worker owner, do not attach a shared worker.

### git branches

The worker owner clones the host's git remote in full. All the code and history in the repository go
to the worker owner's computer, and once a copy has gone over, the host cannot erase it.

The other direction is limited to one branch. A shared worker pushes only to a
`shared/<worker name>/<ticket hash>` branch, and the host decides with `Merge` whether it goes into
the integration branch. Even so, if the push permission the remote service granted does not
distinguish branches, the worker owner's account can push to other branches too. Set up branch
protection rules separately on the remote service.

### What passes through the relay

Both the guest screen and shared work pass through the `dira.im` relay. The ticket bodies a
guest sees, and the tickets, environment variable values, and progress records a shared worker
receives, ride in requests and responses. The relay deletes them once delivery finishes and holds
them for 120 seconds at most. Code does not pass through the relay; it travels to and from the host's
git remote. What stays and for how long is in the tunnel relay section of the
[Privacy Policy](/privacy).

## What it does not do

- There is no feature for a guest to attach the host's project to their own dira app. A guest comes in with a browser only.
- A guest cannot reach the host through the [Engine MCP](/docs/mcp). MCP external access stays for the host alone.
- Granting git remote permission or inviting people is done by a person on the remote service.
- The screen is not pushed in real time. The guest screen also rereads every 15 seconds.

## Glossary

| 한국어 | English |
|---|---|
| 호스트 | Host |
| 손님 | Guest |
| 워커 주인 | Worker owner |
| 공유 워커 | Shared worker |
| 호스팅 | Hosting |
| 확인 문자 | Confirmation code |
| 중계 | Relay |
| 병합 | Merge |
