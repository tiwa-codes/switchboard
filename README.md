# Switchboard

An open-source call centre kit, small enough to read in an afternoon and complete enough to run a floor.

**[Try the live demo](https://switchboard-demo.onrender.com)**, no sign-in needed. It runs on a free plan that sleeps when nobody is using it, so the first visit can take about a minute to load. After that it is quick.

![IVR builder during a test call](docs/screenshots/builder.png)
*A test call lighting up its path through the IVR flow.*

![The live floor with the copilot open](docs/screenshots/wallboard.png)
*The live floor, with the copilot waiting for Confirm before it changes anything.*

- **IVR builder.** Drag menus, digit capture, opening hours, queues, voicemail and transfers onto a canvas. A compiler checks the graph before any caller can fall off it.
- **Phone simulator.** Dial in from the browser with real DTMF keypad tones (and optional speech), and watch the call light up each node it passes through.
- **Queue engine.** Postgres decides which agent gets which caller, using `FOR UPDATE SKIP LOCKED`, and offers each call to the agent who has been free longest. Tests race 30 agents for 300 calls and 8 dispatchers for 120, and prove no call is ever handed out twice.
- **Caller context.** A Lookup step fetches a customer record mid-call ("Hello Bisi", "your meter has 3.2 units left"), and the agent's screen shows who is calling before they answer, marked unverified until the caller proves more than their caller ID.
- **Supervisor tools.** Listen, whisper and barge on any live call, with the audio rules, permissions and an audit log of who did what.
- **Missed-call recovery.** Callers who hang up after waiting, overflow, or leave a voicemail land on a callback list, one entry per number, retried up to three times.
- **AI floor copilot.** Ask the wallboard in plain English ("who is on a call?", "move Kemi to outages"). It runs on Claude with tool use, and every change comes back as a card that only runs when a person presses Confirm. Without credentials, an offline planner answers with the same tools and the same cards.
- **Live wallboard.** Every change in the database is pushed to the browser through `LISTEN/NOTIFY` and server-sent events. You get a desk of your own to take calls next to five simulated agents.
- **Africa's Talking voice adapter.** Speaks the provider's callback and XML protocol, with a mock gateway so nobody needs an account, a phone number or an API key to try it.

```
TypeScript · Next.js 15 · React 19 · React Flow · Tailwind 4 · PostgreSQL 16 · Claude API · Vitest · Playwright
```

## Try it in five minutes

```bash
docker compose up --build          # Postgres + the app
open http://localhost:3000
```

1. Open **IVR builder**. The sample flow for Lumen Power (a made-up electricity company) is already compiled.
2. In the phone panel pick **Wed 10:00** and press **Dial in**. The IVR looks up your number and greets you by name. Press `1`, type `45012345678` and `#`, and it reads your balance back.
3. Open **Wallboard** in a second tab, set **Simulated floor** to `off` (the simulated agents log out), press **Go available**, and dial again. The call rings on your desk with a **Verified** screen pop: the meter number you keyed belongs to the number you called from. Answer it, and the caller's phone in the builder says who picked up.
4. Set the floor to `busy`. On any agent who is on a call, press **L**, **W** or **B** to listen, whisper or barge; the audit log records it.
5. Set the floor to `surge` and watch the queues back up, service level drop, impatient callers hang up and the callback list fill. Press **Call back next** to work it.
6. Press **Ask the floor** and try "how's the floor?", then "move Kemi to outages". Nothing changes until you press **Confirm**. Switch the copilot to **agent** and ask again: the server never gives an agent that tool.
7. Break the flow on purpose: delete a wire, or loop two Say nodes into each other. The compiler names the problem on the node and the Dial button locks.

Prefer a terminal? `pnpm mock-call -- --url http://localhost:3000 --clock open` plays Africa's Talking against the webhook, and you answer the prompts by typing keys.

## Live demo

`DEMO_MODE=1` turns Switchboard into a public demo that strangers can try without breaking it for the next person or running up a bill:

- **A desk each.** Every visitor leases one of eight guest desks on the shared floor, held by an HttpOnly cookie with a random token. A desk nobody has touched for 15 minutes is wound down (its call goes back in the queue, monitoring stops, a claimed callback is marked as no answer) and handed to the next visitor. Empty desks stay off the wallboard.
- **No outside calls.** The copilot always uses the offline planner, even if an API key is set, and the Africa's Talking webhook is off.
- **No shared edits.** Publishing a flow is off. The builder keeps your flow in your browser and the phone simulator runs it from there.
- **Limits.** Writes are rate limited per visitor (40 a minute), and the floor holds at most 120 waiting callers and 60 open callbacks.
- **Resets itself.** With nobody watching, the simulated floor pauses after 2 minutes and resets after 10: calls, callbacks and the audit log are cleared, staff go back to their own queues and the sample flow goes back on the line.

`Dockerfile.demo` runs the app and its own Postgres in one container, sized for a 512 MB instance. The data lives in the container, so it starts fresh every time the host restarts it. `GET /api/health` answers once the database is ready.

### Host it on Render for free

1. Sign in at [render.com](https://render.com) with GitHub and let Render see this repository.
2. In the dashboard choose **New**, then **Blueprint**, and pick the repository. `render.yaml` sets up a free web service from `Dockerfile.demo`.
3. Open the `onrender.com` address it gives you.

A free Render service sleeps after 15 minutes without visitors and takes about a minute to wake on the next visit, so the first page load can be slow.

## Run it for development

Requirements: Node 20+, pnpm 10, and Postgres 16 (Docker is the easy way).

```bash
pnpm install
docker compose up -d db            # Postgres on localhost:5432
pnpm dev                           # http://localhost:3000
```

The app migrates and seeds the database on first request. Point it elsewhere with `DATABASE_URL`.

If port 5432 is already taken, run `DB_PORT=5434 pnpm db:up` and use port 5434 in `DATABASE_URL`. The tests truncate tables, so never point them at a database you care about.

### The copilot on Claude

With no credentials the copilot uses its offline planner. To run it on Claude, sign in once and start the app with `COPILOT_ENGINE=claude`, or set an API key, which switches it on by itself:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
COPILOT_ENGINE=claude pnpm dev
```

It uses `claude-opus-5-6` at `medium` effort by default (`COPILOT_MODEL`, `COPILOT_EFFORT` to change). That model needs 30-day data retention on the account; under zero data retention, set `COPILOT_MODEL=claude-opus-5-5`. If Claude cannot be reached, a turn falls back to the offline planner and says so.

No Docker? `eval "$(scripts/test-db.sh start)"` starts a throwaway local Postgres from your system install and prints the `DATABASE_URL` to use. `scripts/test-db.sh stop` stops it.

## Tests

```bash
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/switchboard
pnpm typecheck
pnpm test                          # unit and database tests in every package
pnpm --filter @switchboard/web exec playwright install chromium   # once
pnpm e2e                           # builds the app and drives it in Chromium
```

| Suite | What it covers |
| --- | --- |
| `packages/engine` (29) | Graph checks (missing start, unwired outputs, duplicate keys, bad hours, bad lookups, silent loops via Tarjan's algorithm), the interpreter (menus, retries, fallbacks, digit capture, lookups and failing data sources, queue outcomes, hang ups), opening hours across time zones, Africa's Talking XML in and out |
| `packages/queue` (26) | A supervisor taking one chosen caller while dispatchers race for them, priority then first-in-first-out ordering, longest-idle dispatch, 30 agents racing for 300 calls, 8 dispatchers racing, decline keeps the caller's place, wrong-state transitions refused, callbacks (dedupe, misdial filter, retries, drop), listen/whisper/barge rules and audio routing, monitoring supervisors kept out of the queue, audit entries, wallboard numbers |
| `apps/web` (49) | The webhook end to end against Postgres (greeting, balance, verified vs phone-only screen pop, voicemail callbacks, timeouts, hang ups, calls keeping their flow after a new publish), the simulated floor, the copilot (role filtering, confirm runs once and only for its own conversation, refused tools, the Claude loop against a scripted client, falling back offline), what the floor headline says needs doing, demo mode (a desk per visitor, expiring leases, publishing and the webhook switched off, caps and rate limits, the copilot staying offline, idle wind-down and reset) |
| `apps/web/e2e` (6) | The builder, a supervisor taking a waiting caller, the compiler blocking a broken flow, a caller going from the simulator onto your desk with a verified screen pop, after-hours voicemail, the copilot proposing and confirming a change and refusing it to an agent |

The concurrency test is worth reading: remove `for update skip locked` from `claimNext` and it fails, because two agents get offered the same caller.

## How it fits together

```mermaid
flowchart LR
  subgraph Browser
    B[IVR builder<br/>React Flow] -->|compile + run| E1[engine<br/>same code]
    P[Phone simulator] --> E1
    W[Wallboard + your desk]
  end
  subgraph Server[Next.js server]
    API[Route handlers]
    C[Copilot<br/>Claude or offline]
    V[Voice webhook] --> E2[engine]
    F[Simulated floor<br/>bots, arrivals, sweeps]
    H[Hub<br/>LISTEN switchboard]
  end
  AT[(Africa's Talking<br/>or pnpm mock-call)] -->|form POST| V
  V -->|XML| AT
  P -->|queued caller| API
  W -->|desk actions| API
  W -->|questions| C
  C -->|tools, confirmed writes| Q
  C -.->|Messages API| CL[(Claude)]
  API --> Q[queue engine]
  F --> Q
  V --> Q
  Q --> DB[(PostgreSQL)]
  DB -->|pg_notify triggers| H
  H -->|server-sent events| W
```

```
packages/engine   Pure TypeScript, no I/O. Graph types, compiler, interpreter, Africa's Talking adapter.
packages/queue    The Postgres queue engine: schema, state machine, wallboard snapshot.
apps/web          Next.js app: builder, wallboard, API routes, simulated floor, webhook.
```

### Decisions worth explaining

**The engine is pure.** `startCall` and `advance` take a session and an input and return a new session plus a list of actions. No clocks, no network, no database. That is why the same code animates the canvas in the browser and answers Africa's Talking on the server, and why its tests run in milliseconds. Time comes in as a parameter, which is also how the simulator can pretend it is Sunday night.

**The compiler is strict about what hurts callers.** Every output must be wired, because an unwired output on a live line means dead air. Cycles are allowed only when they pass through a node that waits for the caller (a menu, a digit capture or a queue); a loop of Say and opening hours nodes would spin forever, so it is found with Tarjan's strongly connected components and rejected. Unreachable nodes are only a warning, so half-built flows can still be tested.

**Postgres is the source of truth for the queue.** A claim locks the agent row, then picks the best waiting call with `FOR UPDATE SKIP LOCKED`. Two agents asking at the same moment get two different calls rather than one waiting on the other's lock, and one agent can never be offered two calls. Every transition checks the state it expects inside the same transaction and refuses otherwise, so a caller hanging up while an agent presses Answer resolves cleanly instead of corrupting state. This holds with any number of app servers.

**Push, not polling.** Triggers on the calls and agents tables call `pg_notify`. One `LISTEN` connection per server turns bursts of changes into at most one snapshot every 150 ms and streams it over server-sent events. Server-sent events instead of WebSockets because traffic is one way and they survive proxies and reconnect on their own.

**Calls keep the flow they started with.** The webhook copies the published graph into the call's session row. Publishing a new flow mid-call never strands a caller on a node that no longer exists. A test covers this.

**Lookups keep the engine pure.** A Lookup node does not fetch anything. It parks the call with a `lookup` action, the host fetches the record however it likes, and feeds the answer back in. `resolveLookups` does that loop for any data source shaped like `(source, value) => record | null`, so the same flow runs against fixtures in tests, the demo records in the browser and a real CRM on the server. A data source that throws sends the caller down the `not_found` path instead of dropping the call.

**Caller ID is not identity.** The screen pop matches the caller's number to a customer, but caller ID can be spoofed, so a number match alone shows as Unverified. The call is Verified only when the caller keyed in something their number cannot prove, here a meter number that belongs to the same customer.

**Fair routing.** Agents asking for work rewards whoever asks first. The dispatcher walks the waiting line in order and offers each call to the longest idle agent who serves that queue, skipping supervisors who are monitoring a call. Calls and agents are both locked with `SKIP LOCKED`, so several dispatchers can run side by side; a test runs eight at once.

**Lost callers are owed a call.** A trigger turns every abandon or overflow after at least five seconds of waiting into a callback (shorter hang ups are usually misdials). A partial unique index keeps one open callback per number however often they try, and "no answer" retries it after a delay, up to three attempts.

**Monitoring is data, audio is a table.** Listen, whisper and barge are a row per supervisor and call with unique indexes (one supervisor per call, one call per supervisor) and a pure `audioRouting(mode)` table of who hears whom, ready for a softphone to mix from. Every change lands in an audit log that also records whether a person or the copilot made it.

**The copilot cannot act on its own.** Three rules live in code, not in the prompt, so no wording can get around them. Tools are filtered by role on the server before the model sees them. Write tools never run when the model calls them; they return a proposal, and only the person's Confirm runs it, once, from the same conversation. Tool results mask phone numbers and are treated as data. The loop is a manual Messages API loop with strict tool schemas and append-only history, rather than a hosted agent, because every write has to stop for a person and the demo has to run on a laptop. A refusal is retried server-side on the API's recommended fallback model.

**The demo floor uses the real engine.** Bots, arrivals (a Poisson process), impatient callers and overflow sweeps all go through the same `QueueStore` API a production deployment would. The wallboard is showing the engine working, not an animation.

## Going live with Africa's Talking

1. Deploy the app somewhere public and set `PUBLIC_URL` to its address and `AT_MODE=live` (this turns off the `?clock=` demo override).
2. In the Africa's Talking dashboard, set your voice number's callback URL to `https://your-app/api/voice/at`.
3. Publish your flow from the builder with **Publish to line**.

What is not wired yet: when a call is queued, Africa's Talking holds it with `<Enqueue>`, and Switchboard's queue engine decides which agent should take it, but connecting the agent's own phone (Africa's Talking `Dequeue`, or a browser softphone) is the next milestone. The XML follows Africa's Talking's documented voice actions and is covered by tests, but it has not been exercised against a live account.

## Roadmap

- Browser softphone for agents over WebRTC (LiveKit), so answering on the wallboard and whisper or barge carry real audio
- `Dequeue` from agent phones for Africa's Talking queues
- Sign-in and per-team queues; agent skills and weights
- Flow version history with diff and rollback
- Call recordings, an audio library for prompts, and wallboard history charts
- Outbound dialing for callbacks instead of marking them by hand

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://postgres:postgres@localhost:5432/switchboard` | Postgres connection |
| `PUBLIC_URL` | request origin | Base for webhook callback URLs |
| `AT_MODE` | `mock` | `live` disables the demo clock override |
| `COPILOT_ENGINE` | Claude if an API key is set, else `offline` | `claude` or `offline` |
| `COPILOT_MODEL` | `claude-opus-5-6` | Model for the copilot |
| `COPILOT_EFFORT` | `medium` | `low` to `max` |
| `NEXT_PUBLIC_REPO_URL` | `https://github.com` | Where the Source link in the header points |

## License

MIT
