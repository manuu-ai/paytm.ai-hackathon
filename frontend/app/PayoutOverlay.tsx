'use client';
import { useEffect, useState } from 'react';
import { inr } from '../lib/api';
import { speak, stopSpeaking, type Lang } from '../lib/voice';

const LINE: Record<Lang, (n: number) => string> = {
  en: (n) => `Claim approved. ${n} rupees have been added to your Paytm Wallet.`,
  hi: (n) => `आपका क्लेम मंज़ूर हो गया। ${n} रुपये आपके पेटीएम वॉलेट में जमा हो गए हैं।`,
  kn: (n) => `ನಿಮ್ಮ ಕ್ಲೈಮ್ ಅನುಮೋದನೆಯಾಗಿದೆ. ${n} ರೂಪಾಯಿ ನಿಮ್ಮ ಪೇಟಿಎಂ ವಾಲೆಟ್‌ಗೆ ಜಮೆ ಆಗಿದೆ.`,
};

/** The "wow" moment: money visibly lands in the wallet, with confetti and a voice confirmation in the user's language. */
export default function PayoutOverlay({ amount, from, to, lang, onClose }: { amount: number; from: number; to: number; lang: Lang; onClose: () => void }) {
  const [shown, setShown] = useState(from);
  useEffect(() => {
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / 1500);
      setShown(Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    speak(LINE[lang](Math.round(amount / 100)), lang);
    const timer = setTimeout(onClose, 9000);
    return () => { cancelAnimationFrame(raf); clearTimeout(timer); stopSpeaking(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="overlay" onClick={onClose}>
      {Array.from({ length: 28 }).map((_, i) => (
        <i key={i} className="confetti" style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i % 7) * 0.12}s`, background: ['#00baf2', '#002e6e', '#f5b700', '#0f8a4b'][i % 4] }} />
      ))}
      <div className="payout" onClick={(e) => e.stopPropagation()}>
        <div className="tick">✓</div>
        <div className="mut small">Claim paid automatically</div>
        <div className="big">+ {inr(amount)}</div>
        <div className="mut small">credited to your Paytm Wallet</div>
        <div className="bal">Wallet balance <b>{inr(shown)}</b></div>
        <button className="btn sm" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}
