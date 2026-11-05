import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { getUser, onAuthChange, refreshSession, type User } from './api';

interface SessionState {
  user: User | null;
  ready: boolean;
}

const SessionContext = createContext<SessionState>({ user: null, ready: false });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ user: getUser(), ready: false });
  useEffect(() => {
    const off = onAuthChange((user) => setState((s) => ({ ...s, user })));
    // The handoff page creates its own session; skip the cookie probe there.
    const boot = location.pathname === '/handoff' ? Promise.resolve(false) : refreshSession();
    boot.finally(() => setState({ user: getUser(), ready: true }));
    return () => {
      off();
    };
  }, []);
  return <SessionContext.Provider value={state}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  return useContext(SessionContext);
}

/** localStorage wrapper that tolerates blocked or unavailable storage. */
export const prefs = {
  get(key: string): string | null {
    try {
      return localStorage.getItem('scp.' + key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem('scp.' + key, value);
    } catch {
      /* preference only */
    }
  },
};
