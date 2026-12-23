"use client";

/** Real DTMF frequency pairs (ITU-T Q.23), so the keypad sounds like a phone. */
const DTMF: Record<string, [number, number]> = {
  "1": [697, 1209], "2": [697, 1336], "3": [697, 1477],
  "4": [770, 1209], "5": [770, 1336], "6": [770, 1477],
  "7": [852, 1209], "8": [852, 1336], "9": [852, 1477],
  "*": [941, 1209], "0": [941, 1336], "#": [941, 1477],
};

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

export function playDtmf(key: string, ms = 140) {
  const pair = DTMF[key];
  const ac = audio();
  if (!pair || !ac) return;
  const gain = ac.createGain();
  gain.gain.setValueAtTime(0, ac.currentTime);
  gain.gain.linearRampToValueAtTime(0.08, ac.currentTime + 0.01);
  gain.gain.setValueAtTime(0.08, ac.currentTime + ms / 1000 - 0.02);
  gain.gain.linearRampToValueAtTime(0, ac.currentTime + ms / 1000);
  gain.connect(ac.destination);
  for (const f of pair) {
    const osc = ac.createOscillator();
    osc.frequency.value = f;
    osc.connect(gain);
    osc.start();
    osc.stop(ac.currentTime + ms / 1000);
  }
}

/** A simple 400 Hz ringback: about 1 second on, 2 seconds off. */
export function playRingback(): () => void {
  const ac = audio();
  if (!ac) return () => {};
  let stopped = false;
  const burst = () => {
    if (stopped) return;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.frequency.value = 400;
    gain.gain.value = 0.05;
    osc.connect(gain).connect(ac.destination);
    osc.start();
    osc.stop(ac.currentTime + 0.9);
  };
  burst();
  const timer = setInterval(burst, 3000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export function speak(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.05;
  const voices = window.speechSynthesis.getVoices();
  u.voice = voices.find((v) => /en-NG/i.test(v.lang)) ?? voices.find((v) => /en-GB/i.test(v.lang)) ?? null;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
}
