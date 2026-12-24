'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import AdminIcon, { TONE_ICON } from './AdminIcon';

const TTL_MS = 5000;
const Ctx = createContext({ show: () => {} });

/**
 * Short confirmations after an action ("Restored the earlier value.").
 * The shell mounts ToastProvider; pages call useToast().show(text, { tone }).
 * tone: ok | warn | bad | info. A toast leaves after 5 s, but not while the
 * pointer or focus is on it; errors that need reading belong in the page.
 */
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const seq = useRef(0);
  const dismiss = useCallback((id) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const show = useCallback((text, { tone = 'ok' } = {}) => {
    seq.current += 1;
    const id = seq.current;
    setItems((xs) => [...xs.slice(-2), { id, text, tone }]);
    return id;
  }, []);
  return (
    <Ctx.Provider value={{ show, dismiss }}>
      {children}
      <div className="con-toasts" role="status" aria-live="polite">
        {items.map((t) => <ToastItem key={t.id} item={t} dismiss={dismiss} />)}
      </div>
    </Ctx.Provider>
  );
}

function ToastItem({ item, dismiss }) {
  const [held, setHeld] = useState(false);
  const onDone = useCallback(() => dismiss(item.id), [dismiss, item.id]);
  useEffect(() => {
    if (held) return undefined;
    const t = setTimeout(onDone, TTL_MS);
    return () => clearTimeout(t);
  }, [held, onDone]);
  return (
    <div className={`con-toast con-tone-${item.tone}`} onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}
         onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <AdminIcon name={TONE_ICON[item.tone] || 'info'} size={16} className={`con-text-${item.tone}`} />
      <span>{item.text}</span>
      <button type="button" className="con-icon-btn con-icon-btn-sm" aria-label="Dismiss" onClick={onDone}><AdminIcon name="close" size={14} /></button>
    </div>
  );
}

export const useToast = () => useContext(Ctx);
