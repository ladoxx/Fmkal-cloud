import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type {
  AuthUserProfile,
  LoginRequest,
  LoginResponse,
  SetupStatusResponse,
  Verify2faRequest,
} from '@fmkal/shared';
import {
  apiRequest,
  clearAccessToken,
  refreshAccessToken,
  setAccessToken,
  subscribeSessionRefresh,
} from '../lib/apiClient';

export interface AuthContextValue {
  readonly user: AuthUserProfile | null;
  readonly accessToken: string | null;
  readonly initialized: boolean | null;
  readonly siteName: string;
  readonly isBootstrapping: boolean;
  readonly isAuthenticated: boolean;
  readonly login: (payload: LoginRequest) => Promise<LoginResponse>;
  readonly verify2fa: (payload: Verify2faRequest) => Promise<LoginResponse>;
  readonly logout: () => Promise<void>;
  readonly refreshProfile: () => Promise<AuthUserProfile | null>;
  readonly markInitialized: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  readonly children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<AuthUserProfile | null>(null);
  const [accessTokenState, setAccessTokenState] = useState<string | null>(null);
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [siteName, setSiteName] = useState<string>('');
  const [isBootstrapping, setIsBootstrapping] = useState<boolean>(true);

  useEffect(() => {
    return subscribeSessionRefresh((session) => {
      if (session) {
        setAccessTokenState(session.accessToken);
        setUser(session.user);
      } else {
        setAccessTokenState(null);
        setUser(null);
      }
    });
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap(): Promise<void> {
      setIsBootstrapping(true);
      try {
        const status = await apiRequest<SetupStatusResponse>('/setup/status', {
          method: 'GET',
          skipAuthRefresh: true,
          skipAuthHeader: true,
        });

        if (cancelled) {
          return;
        }

        setInitialized(status.initialized);
        setSiteName(status.siteName);

        if (status.initialized) {
          const refreshed = await refreshAccessToken();
          if (!cancelled && refreshed) {
            setAccessTokenState(refreshed.accessToken);
            setUser(refreshed.user);
          }
        }
      } catch {
        if (!cancelled) {
          setInitialized((prev) => (prev === null ? true : prev));
        }
      } finally {
        if (!cancelled) {
          setIsBootstrapping(false);
        }
      }
    }

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(
    async (payload: LoginRequest): Promise<LoginResponse> => {
      const response = await apiRequest<LoginResponse>('/auth/login', {
        method: 'POST',
        body: payload,
        skipAuthRefresh: true,
        skipAuthHeader: true,
      });

      if (!response.requires2fa && response.accessToken && response.user) {
        setAccessToken(response.accessToken);
        setAccessTokenState(response.accessToken);
        setUser(response.user);
      }

      return response;
    },
    [],
  );

  const verify2fa = useCallback(
    async (payload: Verify2faRequest): Promise<LoginResponse> => {
      const response = await apiRequest<LoginResponse>('/auth/verify-2fa', {
        method: 'POST',
        body: payload,
        skipAuthRefresh: true,
        skipAuthHeader: true,
      });

      if (response.accessToken && response.user) {
        setAccessToken(response.accessToken);
        setAccessTokenState(response.accessToken);
        setUser(response.user);
      }

      return response;
    },
    [],
  );

  const logout = useCallback(async (): Promise<void> => {
    try {
      await apiRequest<unknown>('/auth/logout', {
        method: 'POST',
        skipAuthRefresh: true,
      });
    } catch {
      // Always clear local session state even if server logout fails
    } finally {
      clearAccessToken();
      setAccessTokenState(null);
      setUser(null);
    }
  }, []);

  const refreshProfile = useCallback(async (): Promise<AuthUserProfile | null> => {
    try {
      const profile = await apiRequest<AuthUserProfile>('/auth/me', {
        method: 'GET',
      });
      setUser(profile);
      return profile;
    } catch {
      return null;
    }
  }, []);

  const markInitialized = useCallback((): void => {
    setInitialized(true);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      accessToken: accessTokenState,
      initialized,
      siteName,
      isBootstrapping,
      isAuthenticated: Boolean(user && accessTokenState),
      login,
      verify2fa,
      logout,
      refreshProfile,
      markInitialized,
    }),
    [
      user,
      accessTokenState,
      initialized,
      siteName,
      isBootstrapping,
      login,
      verify2fa,
      logout,
      refreshProfile,
      markInitialized,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
