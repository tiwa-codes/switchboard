import { describe, expect, it } from "vitest";
import { inputFromAtRequest, parseAtVoiceRequest, renderAtXml } from "../src";

const CB = "https://example.test/api/voice/at";

describe("Africa's Talking adapter", () => {
  it("parses a callback body", () => {
    const req = parseAtVoiceRequest(
      new URLSearchParams({ sessionId: "ATVId_1", isActive: "1", callerNumber: "+2348000000001", dtmfDigits: "2" }),
    );
    expect(req).toMatchObject({ sessionId: "ATVId_1", isActive: true, callerNumber: "+2348000000001", dtmfDigits: "2" });
    expect(() => parseAtVoiceRequest({})).toThrow(/sessionId/);
  });

  it("maps callbacks to flow inputs", () => {
    const base = { sessionId: "s", isActive: true, callerNumber: "+234" };
    const q = (s = "") => new URLSearchParams(s);
    expect(inputFromAtRequest(base, q(), true)).toBeNull();
    expect(inputFromAtRequest({ ...base, dtmfDigits: "1" }, q(), false)).toEqual({ type: "digits", digits: "1" });
    expect(inputFromAtRequest(base, q("event=timeout"), false)).toEqual({ type: "timeout" });
    expect(inputFromAtRequest(base, q("event=overflow"), false)).toEqual({ type: "queue_overflow" });
    expect(inputFromAtRequest({ ...base, isActive: false }, q(), false)).toEqual({ type: "caller_hangup" });
  });

  it("renders a menu as GetDigits with a timeout redirect", () => {
    const xml = renderAtXml(
      [
        { type: "say", text: "Welcome to Tom & Jerry's <shop>" },
        { type: "gather", prompt: "Press 1", minDigits: 1, maxDigits: 1, timeoutSeconds: 8 },
      ],
      { callbackUrl: CB },
    );
    expect(xml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response>' +
        "<Say>Welcome to Tom &amp; Jerry&apos;s &lt;shop&gt;</Say>" +
        `<GetDigits timeout="8" numDigits="1" callbackUrl="${CB}"><Say>Press 1</Say></GetDigits>` +
        `<Redirect>${CB}?event=timeout</Redirect>` +
        "</Response>",
    );
  });

  it("renders queue, voicemail and transfer actions", () => {
    const xml = renderAtXml(
      [
        { type: "enqueue", queue: "tokens", holdMessage: "Hold on", maxWaitSeconds: 60, priority: 0 },
        { type: "record", prompt: "After the tone", maxSeconds: 30 },
        { type: "dial", to: "+2348000000002", announce: "" },
      ],
      { callbackUrl: `${CB}?flow=demo`, holdMusicUrl: "https://example.test/hold.mp3" },
    );
    expect(xml).toContain('<Say>Hold on</Say><Enqueue name="tokens" holdMusic="https://example.test/hold.mp3"/>');
    expect(xml).toContain(`maxLength="30"`);
    expect(xml).toContain(`callbackUrl="${CB}?flow=demo&amp;event=recording"`);
    expect(xml).toContain('<Dial phoneNumbers="+2348000000002"/>');
  });
});
