import Link from "next/link";

const JACKS = [
  {
    href: "/builder",
    n: "01",
    title: "Design the call",
    body: "Drag menus, digit capture, opening hours and queues onto a canvas. A compiler checks every path before a caller can fall off it.",
    color: "var(--color-signal)",
  },
  {
    href: "/builder",
    n: "02",
    title: "Ring it yourself",
    body: "Dial in from the browser with real keypad tones and watch the call light up each node it passes through.",
    color: "var(--color-ring)",
  },
  {
    href: "/wallboard",
    n: "03",
    title: "Run the floor",
    body: "Queued callers land on a live wallboard. Postgres row locks make sure two agents never grab the same call. Take calls yourself.",
    color: "var(--color-live)",
  },
];

const FACTS = [
  ["Postgres", "FOR UPDATE SKIP LOCKED queue"],
  ["LISTEN / NOTIFY", "to server-sent events"],
  ["Pure TS engine", "same code in browser and server"],
  ["Africa's Talking", "voice adapter, mock mode"],
];

export default function Home() {
  return (
    <main className="relative overflow-hidden">
      <Cables />
      <section className="relative mx-auto max-w-6xl px-6 pb-16 pt-20">
        <p className="label animate-rise !text-signal">Open-source call centre kit</p>
        <h1 className="animate-rise mt-4 max-w-4xl text-[clamp(2.6rem,6.5vw,5.6rem)] font-semibold leading-[0.95] tracking-[-0.035em] [animation-delay:80ms]">
          Every call, <span className="text-signal">wired</span> in the open.
        </h1>
        <p className="animate-rise mt-6 max-w-2xl text-lg leading-relaxed text-dim [animation-delay:160ms]">
          Switchboard is a working call centre in one repo: a visual IVR builder, a phone simulator, a queue engine that
          stays correct under load, and a wallboard that updates the moment anything changes. No paid accounts, no phone
          number, no keys.
        </p>
        <div className="animate-rise mt-8 flex flex-wrap gap-3 [animation-delay:240ms]">
          <Link href="/builder" className="btn-hot !px-5 !py-3 !text-sm">
            Open the IVR builder
          </Link>
          <Link href="/wallboard" className="btn !px-5 !py-3 !text-sm">
            Watch the live floor
          </Link>
        </div>
      </section>

      <section className="relative mx-auto grid max-w-6xl gap-3 px-6 md:grid-cols-3">
        {JACKS.map((j, i) => (
          <Link
            key={j.n}
            href={j.href}
            className="bezel animate-rise group p-5 transition hover:-translate-y-0.5"
            style={{ animationDelay: `${300 + i * 90}ms` }}
          >
            <div className="flex items-center gap-3">
              <span className="grid size-9 place-items-center rounded-full border-2" style={{ borderColor: j.color }}>
                <span className="size-3 rounded-full transition group-hover:scale-125" style={{ background: j.color, boxShadow: `0 0 14px ${j.color}` }} />
              </span>
              <span className="font-mono text-xs text-faint">{j.n}</span>
            </div>
            <h2 className="mt-4 text-xl font-semibold">{j.title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-dim">{j.body}</p>
          </Link>
        ))}
      </section>

      <section className="relative mx-auto max-w-6xl px-6 py-16">
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-rail bg-rail md:grid-cols-4">
          {FACTS.map(([a, b]) => (
            <div key={a} className="bg-deck p-4">
              <p className="font-mono text-sm text-ink">{a}</p>
              <p className="mt-1 text-xs text-dim">{b}</p>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}

/** Patch cables strung across the hero, with signal running along them. */
function Cables() {
  const paths = [
    { d: "M-20 120 C 300 40, 520 360, 820 200 S 1300 80, 1500 260", c: "var(--color-signal)", dur: "6s" },
    { d: "M-20 420 C 260 300, 600 520, 900 380 S 1250 300, 1500 460", c: "var(--color-ring)", dur: "8s" },
    { d: "M1500 40 C 1200 200, 1000 60, 760 120", c: "var(--color-live)", dur: "5s" },
  ];
  return (
    <svg className="pointer-events-none absolute inset-0 h-[620px] w-full opacity-60" viewBox="0 0 1440 620" preserveAspectRatio="none" aria-hidden>
      <defs>
        <filter id="glow">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      {paths.map((p, i) => (
        <g key={i}>
          <path d={p.d} fill="none" stroke="var(--color-rail-hi)" strokeWidth="2" />
          <circle r="4" fill={p.c} filter="url(#glow)">
            <animateMotion dur={p.dur} repeatCount="indefinite" path={p.d} />
          </circle>
          <circle r="2.5" fill={p.c} filter="url(#glow)" opacity=".6">
            <animateMotion dur={p.dur} begin={`-${parseFloat(p.dur) / 2}s`} repeatCount="indefinite" path={p.d} />
          </circle>
        </g>
      ))}
    </svg>
  );
}
