import type { Action, CallInput } from "./interpret";

/**
 * Africa's Talking voice adapter.
 *
 * Africa's Talking calls your callback URL with a form encoded POST for every
 * step of a call and expects an XML document of voice actions back. This
 * module translates in both directions and knows nothing about HTTP, so it can
 * be unit tested and reused behind any web framework.
 *
 * The XML uses the documented voice verbs (Say, GetDigits, Enqueue, Record,
 * Dial, Redirect). Switchboard ships with a mock gateway that speaks the same
 * protocol, so none of this needs a live account to try.
 */

export interface AtVoiceRequest {
  sessionId: string;
  isActive: boolean;
  direction?: string;
  callerNumber: string;
  destinationNumber?: string;
  dtmfDigits?: string;
  recordingUrl?: string;
  durationInSeconds?: number;
}

export function parseAtVoiceRequest(form: URLSearchParams | Record<string, string>): AtVoiceRequest {
  const get = (key: string) => (form instanceof URLSearchParams ? form.get(key) : form[key]) ?? undefined;
  const sessionId = get("sessionId");
  if (!sessionId) throw new Error("Africa's Talking request is missing sessionId");
  const duration = get("durationInSeconds");
  return {
    sessionId,
    isActive: get("isActive") === "1" || get("isActive") === "true",
    direction: get("direction"),
    callerNumber: get("callerNumber") ?? "unknown",
    destinationNumber: get("destinationNumber"),
    dtmfDigits: get("dtmfDigits") || undefined,
    recordingUrl: get("recordingUrl") || undefined,
    durationInSeconds: duration ? Number(duration) : undefined,
  };
}

/**
 * Work out what a callback means for the flow. Returns null for the very
 * first callback of a call, which starts the flow rather than advancing it.
 */
export function inputFromAtRequest(req: AtVoiceRequest, query: URLSearchParams, isNewCall: boolean): CallInput | null {
  if (!req.isActive) return { type: "caller_hangup" };
  if (isNewCall) return null;
  if (req.dtmfDigits !== undefined) return { type: "digits", digits: req.dtmfDigits };
  if (query.get("event") === "timeout") return { type: "timeout" };
  if (query.get("event") === "overflow") return { type: "queue_overflow" };
  return { type: "timeout" };
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface RenderOptions {
  /** Absolute URL Africa's Talking should call back for the next step. */
  callbackUrl: string;
  /** Optional hold music for queued callers. */
  holdMusicUrl?: string;
}

export function renderAtXml(actions: Action[], opts: RenderOptions): string {
  const out: string[] = [];
  const say = (text: string) => `<Say>${escapeXml(text)}</Say>`;
  const callback = (event?: string) =>
    escapeXml(event ? `${opts.callbackUrl}${opts.callbackUrl.includes("?") ? "&" : "?"}event=${event}` : opts.callbackUrl);

  for (const action of actions) {
    switch (action.type) {
      case "say":
        out.push(say(action.text));
        break;
      case "gather": {
        const attrs = [
          `timeout="${action.timeoutSeconds}"`,
          action.finishOnKey ? `finishOnKey="${escapeXml(action.finishOnKey)}"` : "",
          action.maxDigits === 1 ? `numDigits="1"` : "",
          `callbackUrl="${callback()}"`,
        ]
          .filter(Boolean)
          .join(" ");
        out.push(`<GetDigits ${attrs}>${say(action.prompt)}</GetDigits>`);
        // Reached only if the caller presses nothing before the timeout.
        out.push(`<Redirect>${callback("timeout")}</Redirect>`);
        break;
      }
      case "enqueue": {
        if (action.holdMessage.trim()) out.push(say(action.holdMessage));
        const music = opts.holdMusicUrl ? ` holdMusic="${escapeXml(opts.holdMusicUrl)}"` : "";
        out.push(`<Enqueue name="${escapeXml(action.queue)}"${music}/>`);
        break;
      }
      case "record":
        out.push(
          `<Record finishOnKey="#" maxLength="${action.maxSeconds}" trimSilence="true" playBeep="true" callbackUrl="${callback("recording")}">${say(action.prompt)}</Record>`,
        );
        break;
      case "dial":
        if (action.announce.trim()) out.push(say(action.announce));
        out.push(`<Dial phoneNumbers="${escapeXml(action.to)}"/>`);
        break;
      case "hangup":
        // The call ends when the response runs out of actions.
        break;
      case "lookup":
        // Resolved by the host before rendering; nothing to send to the network.
        break;
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${out.join("")}</Response>`;
}
