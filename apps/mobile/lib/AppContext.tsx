import type { MeResponseDTO, UserDTO } from '@moment-cover/contracts';
import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api, getStoredUserId, setStoredToken, setStoredUserId } from './api';

interface AppState {
  users: UserDTO[];
  userId: string;
  me: MeResponseDTO | null;
  loading: boolean;
  error: string;
  switchUser: (uid: string) => Promise<void>;
  refresh: () => Promise<MeResponseDTO | null>;
  clearError: () => void;
  payoutEvent: { amount: number; from: number; to: number } | null;
  showPayout: (amount: number, from: number, to: number) => void;
  dismissPayout: () => void;
}

const AppContext = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [users, setUsers] = useState<UserDTO[]>([]);
  const [userId, setUserId] = useState('u_aarav');
  const [me, setMe] = useState<MeResponseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payoutEvent, setPayoutEvent] = useState<{ amount: number; from: number; to: number } | null>(null);

  const loginAndLoad = useCallback(async (uid: string) => {
    setLoading(true);
    setError('');
    try {
      const auth = await api<{ token: string }>('/api/auth/demo', {
        method: 'POST',
        body: { role: 'customer', userId: uid },
      });
      await setStoredToken(auth.token);
      await setStoredUserId(uid);
      setUserId(uid);
      const data = await api<MeResponseDTO>('/api/me', { token: auth.token });
      setMe(data);
    } catch (e: any) {
      setError(e?.message ?? 'Unable to connect to Moment Cover API');
    } finally {
      setLoading(false);
    }
  }, []);

  const refresh = useCallback(async (): Promise<MeResponseDTO | null> => {
    try {
      const data = await api<MeResponseDTO>('/api/me');
      setMe(data);
      setError('');
      return data;
    } catch (e: any) {
      setError(e?.message ?? 'Refresh failed');
      return null;
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const list = await api<UserDTO[]>('/api/demo/users');
        setUsers(list);
      } catch (e: any) {
        setError(`Cannot reach API: ${e?.message ?? 'network error'}`);
      }
      const saved = await getStoredUserId();
      await loginAndLoad(saved);
    })();
  }, [loginAndLoad]);

  return (
    <AppContext.Provider
      value={{
        users,
        userId,
        me,
        loading,
        error,
        switchUser: loginAndLoad,
        refresh,
        clearError: () => setError(''),
        payoutEvent,
        showPayout: (amount, from, to) => setPayoutEvent({ amount, from, to }),
        dismissPayout: () => setPayoutEvent(null),
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
