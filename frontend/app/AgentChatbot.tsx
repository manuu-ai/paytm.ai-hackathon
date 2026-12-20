'use client';
import { useEffect, useRef, useState } from 'react';
import { api, inr } from '../lib/api';
import { canListen, listen, speak, stopSpeaking, type Lang } from '../lib/voice';

export interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  toolsUsed?: string[];
  citations?: string[];
  generatedBy?: 'claude' | 'rules';
  requiresExplicitConfirmation?: boolean;
  ts: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  token: string;
  lang: Lang;
  userName?: string;
  offer: any;
  activePoliciesCount: number;
  onTrace?: (title: string, tone: 'info' | 'ok' | 'warn', lines: string[]) => void;
}

const LANG_LABEL: Record<Lang, string> = { en: 'EN', hi: 'HI', kn: 'KN' };

const GREETING: Record<Lang, (name: string) => string> = {
  en: (n) => `Hi ${n}! I'm Moment Cover Copilot. Ask me about premiums, exclusions, or how claims work. I only use verified policy wording and never issue a policy from chat.`,
  hi: (n) => `नमस्ते ${n}! मैं मोमेंट कवर कोपायलट हूँ। प्रीमियम, बहिष्करण या क्लेम प्रक्रिया के बारे में पूछें। मैं केवल सत्यापित पॉलिसी शर्तों से उत्तर देता हूँ।`,
  kn: (n) => `ನಮಸ್ಕಾರ ${n}! ನಾನು ಮೊಮೆಂಟ್ ಕವರ್ ಕೋಪೈಲಟ್. ಪ್ರೀಮಿಯಂ, ಹೊರತುಪಡಿಸಿದ ಅಂಶಗಳು ಅಥವಾ ಕ್ಲೈಮ್ ಬಗ್ಗೆ ಕೇಳಿ. ನಾನು ದೃಢೀಕೃತ ಪಾಲಿಸಿ ನಿಯಮಗಳಿಂದ ಮಾತ್ರ ಉತ್ತರಿಸುತ್ತೇನೆ.`,
};

export default function AgentChatbot({ open, onOpenChange, token, lang, userName, offer, activePoliciesCount, onTrace }: Props) {
  const [sessionId, setSessionId] = useState('');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [hearing, setHearing] = useState(false);
  const [stopMic, setStopMic] = useState<(() => void) | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const firstName = (userName ?? 'there').split(' ')[0];

  // Reset conversation neatly when switching persona or language.
  useEffect(() => {
    setSessionId('');
    setErr('');
    setMessages([
      {
        id: 'welcome',
        role: 'agent',
        text: GREETING[lang](firstName),
        generatedBy: 'rules',
        toolsUsed: ['get_customer_context'],
        citations: offer ? [`offer:${offer.id}`] : [],
        ts: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
  }, [userName, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (open) {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    }
  }, [messages, busy, open]);

  useEffect(() => () => stopSpeaking(), []);

  const quickPrompts = offer
    ? offer.productCode === 'TRIP_DELAY'
      ? [
          'What is the payout for a 3 hour delay?',
          'What is not covered?',
          'How much is the premium?',
          'Sounds good, buy it',
        ]
      : [
          'Is water damage covered?',
          'How much is the deductible?',
          'How do I file a claim?',
          'Sounds good, buy it',
        ]
    : [
        'How does Flight Delay Cover pay out?',
        'How do I file a screen damage claim?',
        'Can AI reject my claim alone?',
        'Sounds good, buy it',
      ];

  const send = async (raw?: string) => {
    const q = (raw ?? input).trim();
    if (!q || busy || !token) return;
    setInput('');
    setErr('');
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: q,
      ts: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
    setMessages((m) => [...m, userMsg]);
    setBusy(true);
    try {
      const r = await api('/api/agent/chat', {
        method: 'POST',
        token,
        body: { sessionId: sessionId || undefined, offerId: offer?.id, message: q },
      });
      setSessionId(r.sessionId);
      setMessages((m) => [
        ...m,
        {
          id: `a_${Date.now()}`,
          role: 'agent',
          text: r.reply,
          toolsUsed: r.toolsUsed ?? [],
          citations: r.citations ?? [],
          generatedBy: r.generatedBy,
          requiresExplicitConfirmation: !!r.requiresExplicitConfirmation,
          ts: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
      onTrace?.(
        r.requiresExplicitConfirmation ? 'Copilot refused ambiguous purchase' : 'Copilot answered from policy wording',
        r.requiresExplicitConfirmation ? 'warn' : 'info',
        [`Tools: ${(r.toolsUsed ?? []).join(', ') || 'none'}`, `Citations: ${(r.citations ?? []).join(', ') || 'none'}`, `Source: ${r.generatedBy}`],
      );
    } catch (e: any) {
      setErr(e.message ?? 'Agent unavailable');
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = () => {
    if (hearing && stopMic) {
      stopMic();
      setStopMic(null);
      return;
    }
    setErr('');
    const stop = listen(lang, (txt) => setInput(txt), setHearing, setErr);
    if (!stop) {
      setErr('Voice input is not supported in this browser. Try Chrome.');
      return;
    }
    setStopMic(() => stop);
  };

  const readAloud = async (msg: ChatMessage) => {
    if (speakingId === msg.id) {
      stopSpeaking();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(msg.id);
    const res = await speak(msg.text, lang);
    if (!res.ok) {
      setErr(res.reason ?? 'Could not play voice');
      setSpeakingId(null);
    }
  };

  const clearChat = () => {
    stopSpeaking();
    setSpeakingId(null);
    setSessionId('');
    setErr('');
    setMessages([
      {
        id: `welcome_${Date.now()}`,
        role: 'agent',
        text: GREETING[lang](firstName),
        generatedBy: 'rules',
        toolsUsed: ['get_customer_context'],
        citations: offer ? [`offer:${offer.id}`] : [],
        ts: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
  };

  return (
    <>
      {!open && (
        <button className="chat-fab" onClick={() => onOpenChange(true)} aria-label="Open Moment Cover AI Copilot">
          <span className="chat-dot" />
          <span className="chat-fab-text">Ask Moment Cover AI</span>
          {offer && <span className="chat-fab-badge">1 offer</span>}
        </button>
      )}

      {open && (
        <div className="chat-drawer" role="dialog" aria-label="Moment Cover AI Copilot">
          <div className="chat-head">
            <div className="chat-head-left">
              <div className="chat-avatar">AI</div>
              <div>
                <div className="chat-title">Moment Cover Copilot</div>
                <div className="chat-sub">
                  <span className="chat-dot sm" /> Read-only tools · {LANG_LABEL[lang]} ·{' '}
                  {offer ? `${inr(offer.premiumPaise)} offer active` : `${activePoliciesCount} active cover${activePoliciesCount === 1 ? '' : 's'}`}
                </div>
              </div>
            </div>
            <div className="chat-head-actions">
              <button className="chat-icon-btn" title="New chat" onClick={clearChat}>↺</button>
              <button className="chat-icon-btn" title="Close" onClick={() => { stopSpeaking(); onOpenChange(false); }}>✕</button>
            </div>
          </div>

          <div className="chat-body" ref={scrollRef}>
            {messages.map((m) => (
              <div key={m.id} className={`chat-row ${m.role}`}>
                <div className={`chat-bubble ${m.role} ${m.requiresExplicitConfirmation ? 'guardrail' : ''}`}>
                  {m.requiresExplicitConfirmation && (
                    <div className="chat-guard-tag">⚠ Guardrail: Explicit consent required</div>
                  )}
                  <div className="chat-text">{m.text}</div>

                  {m.role === 'agent' && (
                    <div className="chat-meta">
                      <span className={`chat-src ${m.generatedBy === 'claude' ? 'claude' : ''}`}>
                        {m.generatedBy === 'claude' ? 'Claude Verified' : 'Policy Rules'}
                      </span>
                      <button className="chat-speak" onClick={() => readAloud(m)} title="Read aloud">
                        {speakingId === m.id ? '■ Stop' : '🔊 Listen'}
                      </button>
                      <span className="chat-time">{m.ts}</span>
                    </div>
                  )}

                  {m.role === 'agent' && ((m.toolsUsed && m.toolsUsed.length > 0) || (m.citations && m.citations.length > 0)) && (
                    <details className="chat-proof">
                      <summary>Tools & citations ({(m.toolsUsed?.length ?? 0) + (m.citations?.length ?? 0)})</summary>
                      <div className="chat-tags">
                        {(m.toolsUsed ?? []).map((t) => (
                          <span key={t} className="chat-tag tool">{t}</span>
                        ))}
                        {(m.citations ?? []).map((c) => (
                          <span key={c} className="chat-tag cite">{c}</span>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </div>
            ))}

            {busy && (
              <div className="chat-row agent">
                <div className="chat-bubble agent typing">
                  <span /><span /><span />
                </div>
              </div>
            )}

            {err && <div className="chat-err">{err}</div>}
          </div>

          <div className="chat-chips">
            {quickPrompts.map((p) => (
              <button key={p} className="chat-chip" disabled={busy} onClick={() => send(p)}>
                {p}
              </button>
            ))}
          </div>

          <div className="chat-input-bar">
            {canListen() && (
              <button
                type="button"
                className={`chat-mic ${hearing ? 'on' : ''}`}
                onClick={toggleMic}
                title={hearing ? 'Stop listening' : 'Speak your question'}
              >
                {hearing ? '●' : '🎤'}
              </button>
            )}
            <input
              value={input}
              placeholder={hearing ? 'Listening...' : 'Ask about coverage, price, exclusions...'}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && send()}
              disabled={busy}
            />
            <button className="chat-send" disabled={busy || !input.trim()} onClick={() => send()}>
              Send
            </button>
          </div>
          <div className="chat-foot">LLM writes words · Rules decide money · Never auto-issues or auto-rejects</div>
        </div>
      )}
    </>
  );
}
