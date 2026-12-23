# Switchboard

An open-source call centre kit, small enough to read in an afternoon and complete enough to run a floor.

- **IVR builder.** Drag menus, digit capture, opening hours, queues, voicemail and transfers onto a canvas. A compiler checks the graph before any caller can fall off it.
- **Phone simulator.** Dial in from the browser with real DTMF keypad tones (and optional speech), and watch the call light up each node it passes through.
- **Queue engine.** Postgres decides which agent gets which caller, using `FOR UPDATE SKIP LOCKED`. A test races 30 agents for 300 calls and proves no call is ever handed out twice.
- **Live wallboard.** Every change in the database is pushed to the browser through `LISTEN/NOTIFY` and server-sent events. You get a desk of your own to take calls next to five simulated agents.
- **Africa's Talking voice adapter.** Speaks the provider's callback and XML protocol, with a mock gateway so nobody needs an account, a phone number or an API key to try it.

```
TypeScript · Next.js 15 · React 19 · React Flow · Tailwind 4 · PostgreSQL 16 · Vitest · Playwright
```

## Try it in five minutes

```bash
docker compose up --build          # Postgres + the app
open http://localhost:3000
```

1. Open **IVR builder**. The sample flow for Lumen Power (a made-up electricity company) is already compiled.
2. In the phone panel pick **Wed 10:00**, press **Dial in**, press `1`, type an 11 digit meter number and `#`. Watch the path light up and hear the number read back digit by digit.
3. Open **Wallboard** in a second tab, press **Go available** on your desk, and dial again. The call rings on your desk with the meter number already on screen. Answer it, and the caller's phone in the builder says who picked up.
4. Set **Simulated callers** to `surge` and watch the queues back up, service level drop and impatient callers hang up.
5. Break the flow on purpose: delete a wire, or loop two Say nodes into each other. The compiler names the problem on the node and the Dial button locks.

Prefer a terminal? `pnpm mock-call -- --url http://localhost:3000 --clock open` plays Africa's Talking against the webhook, and you answer the prompts by typing keys.

## Run it for development

Requirements: Node 20+, pnpm 10, and Postgres 16 (Docker is the easy way).

```bash
pnpm install
docker compose up -d db            # Postgres on localhost:5432
pnpm dev                           # http://localhost:3000
```

The app migrates and seeds the database on first request. Point it elsewhere with `DATABASE_URL`.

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
| `packages/engine` (24) | Graph checks (missing start, unwired outputs, duplicate keys, bad hours, silent loops via Tarjan's algorithm), the interpreter (menus, retries, fallbacks, digit capture, queue outcomes, hang ups), opening hours across time zones, Africa's Talking XML in and out |
| `packages/queue` (11) | Priority then first-in-first-out ordering, queue membership, one call per agent, 30 agents racing for 300 calls, decline keeps the caller's place, wrong-state transitions refused, abandon frees a ringing agent, overflow sweeps, notifications, wallboard numbers |
| `apps/web` (8) | The webhook handler end to end against Postgres, timeouts, hang ups, calls keeping their flow after a new publish, the simulated floor |
| `apps/web/e2e` (4) | The builder, the compiler blocking a broken flow, a caller going from the simulator onto your desk, after-hours voicemail |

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
    V[Voice webhook] --> E2[engine]
    F[Simulated floor<br/>bots, arrivals, sweeps]
    H[Hub<br/>LISTEN switchboard]
  end
  AT[(Africa's Talking<br/>or pnpm mock-call)] -->|form POST| V
  V -->|XML| AT
  P -->|queued caller| API
  W -->|desk actions| API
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

**The demo floor uses the real engine.** Bots, arrivals (a Poisson process), impatient callers and overflow sweeps all go through the same `QueueStore` API a production deployment would. The wallboard is showing the engine working, not an animation.

## Going live with Africa's Talking

1. Deploy the app somewhere public and set `PUBLIC_URL` to its address and `AT_MODE=live` (this turns off the `?clock=` demo override).
2. In the Africa's Talking dashboard, set your voice number's callback URL to `https://your-app/api/voice/at`.
3. Publish your flow from the builder with **Publish to line**.

What is not wired yet: when a call is queued, Africa's Talking holds it with `<Enqueue>`, and Switchboard's queue engine decides which agent should take it, but connecting the agent's own phone (Africa's Talking `Dequeue`, or a browser softphone) is the next milestone. The XML follows Africa's Talking's documented voice actions and is covered by tests, but it has not been exercised against a live account.

## Roadmap

- Browser softphone for agents over WebRTC (LiveKit), so answering on the wallboard connects real audio
- `Dequeue` from agent phones for Africa's Talking queues
- Sign-in and per-team queues; agent skills and weights
- Flow version history with diff and rollback
- Call recordings and wallboard history charts

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://postgres:postgres@localhost:5432/switchboard` | Postgres connection |
| `PUBLIC_URL` | request origin | Base for webhook callback URLs |
| `AT_MODE` | `mock` | `live` disables the demo clock override |
| `NEXT_PUBLIC_REPO_URL` | `https://github.com` | Where the Source link in the header points |

## License

MIT
