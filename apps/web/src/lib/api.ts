import { useAuthStore } from '@/stores/authStore';

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '') || 'http://localhost:8080';

export const WS_BASE_URL =
  process.env.NEXT_PUBLIC_WS_URL?.replace(/\/$/, '') || API_BASE_URL;

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let refreshPromise: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        useAuthStore.getState().clearSession();
        return null;
      }
      const data = (await res.json()) as {
        user: {
          id: string;
          email: string;
          name: string;
          avatarUrl: string | null;
          isSystemAdmin: boolean;
        };
        accessToken: string;
      };
      useAuthStore.getState().setSession(data.user, data.accessToken);
      return data.accessToken;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean } = {},
): Promise<T> {
  const { skipAuth, headers, ...rest } = options;
  const token = useAuthStore.getState().accessToken;

  const makeHeaders = (t: string | null): HeadersInit => {
    const base: Record<string, string> = {};
    if (!(rest.body instanceof FormData)) {
      base['Content-Type'] = 'application/json';
    }
    if (!skipAuth && t) {
      base['Authorization'] = `Bearer ${t}`;
    }
    if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
      Object.assign(base, headers);
    }
    return base;
  };

  let res = await fetch(`${API_BASE_URL}${path}`, {
    ...rest,
    headers: makeHeaders(token),
    credentials: 'include',
  });

  if (res.status === 401 && !skipAuth && !path.startsWith('/api/auth/')) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      res = await fetch(`${API_BASE_URL}${path}`, {
        ...rest,
        headers: makeHeaders(newToken),
        credentials: 'include',
      });
    }
  }

  if (!res.ok) {
    let code = 'API_ERROR';
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as {
        error?: { code?: string; message?: string };
      };
      code = errBody.error?.code || code;
      message = errBody.error?.message || message;
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(res.status, code, message);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}
