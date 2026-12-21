# Website Ops Slack bot

The Slack app for the Ops dashboard. It runs inside this site (no separate
server): Slack calls `/api/slack/*` on www.synergylabs.co.

| In Slack | What happens |
|---|---|
| `/task Fix the pricing table on mobile` | Adds a task to the Ops board right away (Intake, medium impact, Synergy) |
| `/task` | Opens the **New Ops task** form: title, details, site, impact, wanted-by |
| Message ⋮ → **Send to Ops** | The same form, filled in from the message, with a link back to it |
| ⚡ Shortcuts → **New Ops task** | The same form, empty |
| `@Website Ops how many leads this week?` | Claude answers in the thread from Ops data (read-only) |
| DM the bot | Same as a mention |

It also posts to one channel (`SLACK_OPS_CHANNEL`):

- a task moved to **Staging**, **Live** or **Pushback**
- a new **real** form submission on either site (tests are skipped by the Forms tab's rules)
- health checks that **start failing** (the same ones the alert email gets)
- the **Monday digest**: subject line plus the open-task summary

Tasks filed from Slack get the source `slack` and go through `createRequest()`,
the same path as the agent API's `POST /request`. People are matched by Slack
member ID (Pavel, Andrew, Shawn, Tulkin, Chris), then by their Slack email in
`OPS_PEOPLE_EMAILS`. Anyone else is recorded as "Name (Slack)", and their
asks count as Pavel's.

Code: `src/pages/api/slack/[kind].ts` (route), `src/lib/ops/slackbot.ts`
(commands, form, questions), `src/lib/ops/slack.ts` (Web API, signatures,
channel posts).

## Environment variables (Vercel, Production)

| Name | Where it comes from |
|---|---|
| `SLACK_SIGNING_SECRET` | api.slack.com/apps → Website Ops → Basic Information → App Credentials → Signing Secret |
| `SLACK_BOT_TOKEN` | OAuth & Permissions → Bot User OAuth Token (`xoxb-…`), after installing the app |
| `SLACK_OPS_CHANNEL` | Channel ID (`C…`) for updates: open the channel → channel name → bottom of the About tab. Leave it unset to turn updates off |
| `ANTHROPIC_API_KEY` | Already used by Ops. Needed for questions; the account needs credit |
| `OPS_BOT_MODEL` | Optional. Defaults to `claude-opus-5-5` |
| `OPS_PEOPLE_EMAILS` | Optional, already used by Ops: `Andrew=andrew@…,Shawn=shawn@…` |

With `SLACK_SIGNING_SECRET` unset, every Slack request is refused (401).
With `SLACK_BOT_TOKEN` or `SLACK_OPS_CHANNEL` unset, channel updates do nothing
and never break the code that triggers them.

## Setup

1. **Create the app.** api.slack.com/apps → Create New App → **Paste a manifest**
   → choose the Bolder Apps workspace → paste
   `docs/slack-app-manifest.json`. Slack warns that the event URL is
   not verified yet; that's expected until step 3.
2. **Install it.** Install App → Install to Workspace. Copy the Bot User
   OAuth Token and the Signing Secret into Vercel (Production) as above, and
   add `SLACK_OPS_CHANNEL`.
3. **Deploy**, then in the app settings go to Event Subscriptions and click
   **Retry** next to the Request URL. It should turn green: the route answers
   Slack's `url_verification` challenge.
4. **Invite the bot** to the updates channel (`/invite @Website Ops`). Public
   channels work without an invite (`chat:write.public`), but private ones need it.
   Send to Ops needs the bot to see the channel too, for the link back to the
   message. Without that, the task is still filed, just without the link.
5. Try it: `/task help`, then `/task Test task from Slack` (and move or delete
   the test card on the board).

## Notes

- Slack wants an answer within 3 seconds. The route answers first and does the
  Sanity write or the Claude call afterwards (`waitUntil`), then confirms
  through the command's `response_url` or by DM.
- Event retries (`x-slack-retry-num`) are acknowledged and ignored, so a slow
  answer is never posted twice.
- Astro's built-in cross-site form check is off (`security.checkOrigin: false`)
  because Slack posts form-encoded bodies. The same check runs in
  `src/lib/originCheck.ts` for every route except `/api/slack/*`, which checks
  Slack's signature instead (HMAC-SHA256, timestamps older than 5 minutes refused).
- Questions are single-turn: the bot doesn't read earlier messages in the thread.
- Card links open the Tasks tab for the site (`/ops#synergy/Tasks`). There is
  no per-card deep link yet.
