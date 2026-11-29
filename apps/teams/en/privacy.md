# Privacy Policy

> The Korean version of this document is the authoritative text. This English page is a
> reference translation, and where the two differ the Korean version governs.

Proofer Inc. (프루퍼 주식회사, "the Company") runs dira, the engine and the app together, and
handles personal information as set out below.

## 1. Purposes of processing

The Company looks at whether anyone actually opens the app (`dira teams`) and where they stop
partway through onboarding. It counts how many installs are running and a handful of screen
actions. Not even the Company knows who is using it.

When that same app runs into an error, the Company receives the error to find the cause and fix
it.

The website carries one support chat widget. Questions that arrive through it get an answer,
and when the same person asks again, the earlier conversation is there to read.

## 2. What is processed

The app has no login and no account. It does not identify a person - it counts one install,
anonymously.

| Item | What it is | Where it lives |
|---|---|---|
| Install identifier (`install_id`) | A random UUID naming this one install on this Mac. Sent as the GA4 `client_id`, and the same value also goes as the GA4 user property `install_id` | `~/.config/dira/analytics.json` |
| Session identifier (`session_id`) | One stretch of using the app after you open it. Sent as the GA4 `session_id` | The server process's memory (nothing is written to a file) |

Neither value is tied to a name, an email address, or an account. The events that ride on
these identifiers to GA4 are the eight below and nothing else.

| Event | When | Parameters |
|---|---|---|
| `app_open` | A user session starts (before the first event, and again after 30 minutes of no activity) | `app_version`, `shell` (`desktop`\|`browser`) |
| `screen_view` | A screen opens | `screen` (`root`\|`board`\|`ticket`\|`workers`\|`personas`\|`protocols`\|`home`) |
| `project_add` | A project was added | `method` (`create`\|`register`) |
| `worker_create` | A worker was created successfully | `engine` (`claude`\|`codex`\|`other`), `cron_ok` (bool) |
| `ticket_create` | A ticket was issued, or a request submitted, successfully | `kind` (`work`\|`request`\|`feedback`) |
| `answer_submit` | A person wrote the answer in an answer round trip | None |
| `feedback_submit` | `Open a GitHub issue` was pressed in the `Send feedback` dialog | None |
| `analytics_off` | Analytics is turned off (one last event, just before it goes quiet) | None |

The values are counts, booleans, and enums fixed in advance. There is no free text anywhere
among them.

While usage analytics is on, the app sends one error report to the Company's server (Vercel)
each time an error happens. Turning analytics off stops error reports as well.

| Item | What it is |
|---|---|
| Identifiers and app details | The install and session identifiers above, the app version (`app_version`), and how the app runs (`shell`) |
| Error classification | Where the error happened (`source`), what kind it was (`kind`), the screen's route pattern (`route`, shaped like `/p/[project]/tickets/[hash]` rather than the actual URL), and when (`at`) |
| Error content | The error message (`message`) and stack trace (`stack`), verbatim |
| Raw log | The log the app left just before the error (`raw`): the last 200 lines of the app server's stderr and stdout, the app server log held by the desktop app, or the last 50 console errors on the screen, whichever matches where the error happened. Up to 64 KB |

Before sending, the absolute path of the home directory is replaced with `~` in every string, so
that the Mac user name built into those paths is left out. Everything else is sent as it was, so
the stack and the raw log can contain file paths under the home directory, project names, ticket
hashes, and whatever lines were in the log when the error hit. No key in a report holds an IP
address, but the Vercel server receiving the request can see the connecting IP address, as with
any web request.

The website this page belongs to, `dira.proofer.tech`, collects visit totals through Vercel
Analytics without cookies. Those totals are page views counted by path, and they do not
identify an individual visitor.

The support widget is quiry (`quiry.me`), which the Company runs itself. Opening this page
makes your browser fetch the widget loader and the widget settings from the quiry server. That
request goes out even if you never open the chat window, and the quiry server sees the
connecting IP address, your browser, and the date and time. The chat window itself loads when
you hover over or click the launcher. If this browser has shown the chat window before, it
loads shortly after the page opens so unread replies can be shown. Loading the chat window
creates one anonymous value that tells this browser apart.

Ask a question in the chat window and what you write there is added to that: the question
itself, any name or email address you leave so a reply can reach you, and the address of the
page you asked from. The question is free text, so the Company does not decide in advance what
goes into it. Leave out whatever you would rather not write, and ask anyway.

## 3. What is never processed

None of the following goes into any parameter of any event.

File paths, project names, queue roots, ticket hashes, ticket titles, ticket bodies, persona
names, agent output, account information, source code.

This is not a promise in prose but the means of carrying it out. The
[`Events` type](https://github.com/proofer-tech/dira/blob/master/apps/teams/lib/analytics.ts)
that defines the events and their parameters closes the table, so a name or a parameter that
is not in the table fails to compile. The code has no way to slip a new value out.

Everything up to here is about the events the app sends. Error reports carry raw logs as they
are, so this list does not apply to them. What can be in them is in section 2. The website's support widget leaves
the visitor's browser directly without passing through the app, so it stays outside this
table. What rides on the widget is in section 2.

## 4. Cookies

The app plants no cookies. It does not use `gtag.js`; the server sends events straight to
Google Analytics 4 over the Measurement Protocol. Vercel Analytics, which the website uses,
is cookieless as well.

The support widget plants no cookies either. It keeps values in browser storage
(localStorage) instead.

| Name | Where | What | How long |
|---|---|---|---|
| Values starting with `quiry:` | This website (`dira.proofer.tech`) | The launcher's color, position, and logo, and whether this browser has shown the chat window | Until you clear browser storage |
| Widget session | The chat window (`quiry.me`) | An anonymous value that tells visitors apart, and picking up an earlier conversation | Until you clear browser storage |

The first value appears even if you never open the chat window. It is not tied to a name or an
account. The second appears when the chat window loads. To shut out the widget entirely, block
requests to `quiry.me` in your browser.

## 5. Retention and deletion

How long GA4 keeps something depends on what it is (checked in the GA4 console on
2026-08-02).

| What | Retention |
|---|---|
| Event data - the eight events and their parameters | 2 months |
| User data - data tied to the install identifier | 14 months |

The Company stores error reports privately on Vercel, keeps each for 90 days from the day it
arrives, and then destroys it.

The file left behind locally, `~/.config/dira/analytics.json`, is on your own Mac and not on
the Company's side. Delete the file and it is gone that moment; the next run issues a new
install identifier. Error reports already sent are not removed by deleting the file; they stay
until their 90 days are up and are then destroyed.

## 6. Processors and transfers abroad

| Processor | Work | Country |
|---|---|---|
| Google LLC | Collecting and analyzing GA4 events | United States |
| Vercel Inc. | Website hosting and visit totals; receiving and storing error reports; running the support widget | United States |
| Supabase, Inc. | Storing support widget conversations and contact details | United States |
| Plus Five Five, Inc. (Resend) | Sending support widget verification codes and reply notification emails | United States |

The Company runs the support widget, quiry, itself. So the widget is not a processor; the
companies quiry relies on are in the table above. quiry runs on Vercel's Seoul region, and
conversations are stored in Supabase's Seoul region. Both companies are operated by US
entities, so the table lists the United States regardless of where the data is stored. Resend
sends email from the United States.

Beyond these four, the Company gives personal information to no third party.

## 7. Your rights

- **Turning it off** - the gear at the top right of the app › `Settings` dialog, third
  section. It starts on, and one button turns it off. From that moment nothing goes out, error reports
  included.
- **Deleting** - delete `~/.config/dira/analytics.json` and the install identifier goes with
  it. You are counted again as a new install, unconnected to the earlier statistics. To have
  error reports already sent removed before their retention period ends, send the `install_id`
  from that file to the address below before you delete it.
- **Asking** - info@proofer.tech

## 8. Privacy officer

| Item | Detail |
|---|---|
| Name | Hansol Lim (임한솔), representative |
| Contact | info@proofer.tech |

## 9. Company information

| Item | Detail |
|---|---|
| Company | Proofer Inc. (프루퍼 주식회사) |
| Representative | Hansol Lim (임한솔) |
| Business registration number | 337-81-03650 |
| Address | 421A, 2F, 47 Gangnam-daero 112-gil, Gangnam-gu, Seoul, Korea |
| Contact | info@proofer.tech |

## 10. Effective date

This policy takes effect on 2026-11-29. This revision replaces the website's support widget
with quiry, which the Company runs itself. Changed are the support widget entry in section 2,
cookies and storage in section 4, and the processor table in section 6. The version before it
took effect on 2026-10-21 and added error reports from the app.
