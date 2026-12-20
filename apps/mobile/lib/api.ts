import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';
const TOKEN_KEY = 'mc_auth_token';
const USER_KEY = 'mc_active_user';

let memoryFallback: Record<string, string> = {};

function makeIdempotencyKey(): string {
  const rand = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `mob_${rand.slice(0, 28)}`;
}

export async function getStoredToken(): Promise<string | null> {
  try {
    if (Platform.OS === 'web') return memoryFallback[TOKEN_KEY] ?? null;
    return await SecureStore.getItemAsync(TOKEN_KEY);
  } catch {
    return memoryFallback[TOKEN_KEY] ?? null;
  }
}

export async function setStoredToken(token: string | null): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (token) memoryFallback[TOKEN_KEY] = token;
      else delete memoryFallback[TOKEN_KEY];
      return;
    }
    if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
    else await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {
    if (token) memoryFallback[TOKEN_KEY] = token;
    else delete memoryFallback[TOKEN_KEY];
  }
}

export async function getStoredUserId(): Promise<string> {
  try {
    if (Platform.OS === 'web') return memoryFallback[USER_KEY] ?? 'u_aarav';
    return (await SecureStore.getItemAsync(USER_KEY)) ?? 'u_aarav';
  } catch {
    return memoryFallback[USER_KEY] ?? 'u_aarav';
  }
}

export async function setStoredUserId(uid: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      memoryFallback[USER_KEY] = uid;
      return;
    }
    await SecureStore.setItemAsync(USER_KEY, uid);
  } catch {
    memoryFallback[USER_KEY] = uid;
  }
}

export async function api<T = any>(
  path: string,
  options: { method?: string; token?: string; body?: unknown; idem?: boolean; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const token = options.token ?? (await getStoredToken());
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.idem || options.idempotencyKey) {
    headers['idempotency-key'] = options.idempotencyKey ?? makeIdempotencyKey();
  }
  const res = await fetch(API_URL + path, {
    method: options.method ?? 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}
