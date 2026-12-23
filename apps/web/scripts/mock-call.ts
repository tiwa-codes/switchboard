/**
 * A tiny stand-in for Africa's Talking's voice gateway, for your terminal.
 *
 * It sends the same form-encoded callbacks Africa's Talking would, reads the
 * XML Switchboard returns, speaks it as text, and asks you for key presses.
 *
 *   pnpm mock-call                       # uses the real time of day
 *   pnpm mock-call -- --clock open       # pretend it is Wednesday 10:00 in Lagos
 *   pnpm mock-call -- --url http://localhost:3000 --caller +2348031234567
 */
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]!;
  if (a.startsWith("--")) args.set(a.slice(2), process.argv[i + 1] ?? "");
}
const base = (args.get("url") ?? "http://localhost:3000").replace(/\/$/, "");
const caller = args.get("caller") ?? "+2348031234567";
const clock = args.get("clock");
const sessionId = `ATVId_mock_${Date.now().toString(36)}`;
const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });
// Read lines through one iterator so piped input (handy for scripted demos) is not lost.
const lines = rl[Symbol.asyncIterator]();
async function ask(prompt: string): Promise<string> {
  stdout.write(prompt);
  const line = await lines.next();
  if (!stdin.isTTY) stdout.write(`${line.value ?? ""}\n`);
  return line.done ? "" : line.value;
}

const amber = (s: string) => `\x1b[33m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const unescape = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const attr = (tag: string, name: string) => {
  const m = new RegExp(`${name}="([^"]*)"`).exec(tag);
  return m ? unescape(m[1]!) : undefined;
};

async function post(url: string, fields: Record<string, string>): Promise<string> {
  const body = new URLSearchParams({ sessionId, callerNumber: caller, destinationNumber: "+2342010000000", direction: "Inbound", ...fields });
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  if (!res.ok) throw new Error(`Switchboard answered ${res.status}: ${await res.text()}`);
  return res.text();
}

async function hangUp(extra: Record<string, string> = {}) {
  await post(`${base}/api/voice/at`, { isActive: "0", durationInSeconds: "42", ...extra });
  console.log(dim("\n· call ended"));
  rl.close();
}

async function main() {
  console.log(dim(`Dialling ${base} as ${caller} (session ${sessionId})${clock ? `, clock pinned to ${clock}` : ""}\n`));
  let xml = await post(`${base}/api/voice/at${clock ? `?clock=${clock}` : ""}`, { isActive: "1" });

  for (;;) {
    // Walk the top level verbs in order.
    const verbs = xml.match(/<(Say|GetDigits|Redirect|Enqueue|Record|Dial)\b[^>]*?(\/>|>[\s\S]*?<\/\1>)/g) ?? [];
    let next: { url: string; fields: Record<string, string> } | null = null;

    for (const verb of verbs) {
      const name = /^<(\w+)/.exec(verb)![1];
      const inner = (/<Say>([\s\S]*?)<\/Say>/.exec(verb)?.[1] ?? "").trim();
      if (name === "Say") console.log(amber(`IVR: ${unescape(inner)}`));
      if (name === "GetDigits") {
        console.log(amber(`IVR: ${unescape(inner)}`));
        const single = attr(verb, "numDigits") === "1";
        const answer = (await ask(dim(single ? "Press a key (Enter to stay silent): " : "Type digits then Enter (empty to stay silent): "))).trim();
        if (answer) {
          next = { url: attr(verb, "callbackUrl")!, fields: { isActive: "1", dtmfDigits: single ? answer[0]! : answer } };
          break;
        }
      }
      if (name === "Redirect" && !next) {
        next = { url: unescape(verb.replace(/<\/?Redirect>/g, "")), fields: { isActive: "1" } };
        break;
      }
      if (name === "Enqueue") {
        console.log(dim(`\n· holding in the "${attr(verb, "name")}" queue. Open ${base}/wallboard to see the call.`));
        await ask(dim("Press Enter to hang up. "));
        return hangUp();
      }
      if (name === "Record") {
        console.log(amber(`IVR: ${unescape(inner)}`));
        await ask(dim(`· beep, recording up to ${attr(verb, "maxLength")}s. Press Enter to finish. `));
        return hangUp({ recordingUrl: "https://example.invalid/recording.mp3" });
      }
      if (name === "Dial") {
        console.log(dim(`· transferring to ${attr(verb, "phoneNumbers")}`));
        return hangUp();
      }
    }
    if (!next) return hangUp();
    xml = await post(next.url, next.fields);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  rl.close();
  process.exit(1);
});
