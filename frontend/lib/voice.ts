// Browser-native voice: Web Speech API. No keys, no servers of ours. Works best in Chrome; always degrades gracefully.
const TAG = { en: 'en-IN', hi: 'hi-IN', kn: 'kn-IN' } as const;
const NAME = { en: 'English', hi: 'Hindi', kn: 'Kannada' } as const;
export type Lang = keyof typeof TAG;
export const asLang = (x: string | undefined): Lang => (x === 'hi' || x === 'kn' ? x : 'en');

function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    const v = speechSynthesis.getVoices();
    if (v.length) return resolve(v);
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1200);
  });
}

export async function speak(text: string, lang: Lang): Promise<{ ok: boolean; reason?: string }> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return { ok: false, reason: 'This browser cannot read aloud.' };
  const voices = await loadVoices();
  const voice = voices.find((v) => v.lang.replace('_', '-').toLowerCase() === TAG[lang].toLowerCase()) ?? voices.find((v) => v.lang.toLowerCase().startsWith(lang));
  if (!voice && lang !== 'en') return { ok: false, reason: `No ${NAME[lang]} voice is installed in this browser. Try Chrome on Android, or install a ${NAME[lang]} voice.` };
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = TAG[lang];
  if (voice) u.voice = voice;
  u.rate = 0.95;
  speechSynthesis.speak(u);
  return { ok: true };
}
export const stopSpeaking = () => { if (typeof window !== 'undefined' && 'speechSynthesis' in window) speechSynthesis.cancel(); };

export const canListen = () => typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

/** Dictation. Returns a stop function, or null if the browser has no speech recognition. */
export function listen(lang: Lang, onText: (t: string) => void, onState: (listening: boolean) => void, onError: (m: string) => void): (() => void) | null {
  const SR = typeof window !== 'undefined' ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : null;
  if (!SR) return null;
  const r = new SR();
  r.lang = TAG[lang];
  r.interimResults = true;
  r.continuous = false;
  r.onresult = (e: any) => onText(Array.from(e.results).map((x: any) => x[0].transcript).join(' '));
  r.onend = () => onState(false);
  r.onerror = (e: any) => { onState(false); onError(e.error === 'not-allowed' ? 'Microphone permission was denied.' : e.error === 'network' ? 'Speech recognition needs an internet connection.' : `Could not hear you (${e.error}).`); };
  r.start();
  onState(true);
  return () => r.stop();
}
