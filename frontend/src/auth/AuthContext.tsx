import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError, createApiClient, type ApiClient } from "../api/client";
import type { LoginDoor, LoginResponse, User, UserRole } from "../api/types";
import { useI18n } from "../i18n";

const STAFF_ROLES: ReadonlySet<UserRole> = new Set(["admin", "manager", "observer"]);
const OBSERVER_ALLOWED_SLUGS: ReadonlySet<string> = new Set(["leads", "profile", "knowledge"]);
const MANAGER_DENIED_SLUGS: ReadonlySet<string> = new Set(["audit", "users"]);
const OAUTH_REQ_RE = /^[A-Za-z0-9_-]{32,64}$/;

export function isStaffRole(role: UserRole | undefined | null): boolean {
  return Boolean(role && STAFF_ROLES.has(role));
}

export function isAdminRole(role: UserRole | undefined | null): boolean {
  return role === "admin";
}

export function isPartnerRole(role: UserRole | undefined | null): boolean {
  return role === "partner";
}

/** Mirror of server role policy for sidebar courtesy disabling (server always enforces). */
export function canAccessAdminSection(slug: string, role: UserRole | undefined | null): boolean {
  if (!role || !STAFF_ROLES.has(role)) return false;
  if (role === "admin") return true;
  if (role === "manager") return !MANAGER_DENIED_SLUGS.has(slug);
  if (role === "observer") return OBSERVER_ALLOWED_SLUGS.has(slug);
  return false;
}

/** Allowlisted post-login target preventing open redirects on ?oauth= parameters. */
export function safePostLoginTarget(role: UserRole, oauthParam?: string | null): string {
  if (oauthParam && OAUTH_REQ_RE.test(oauthParam)) {
    return `/oauth/consent?req=${oauthParam}`;
  }
  if (role === "partner") return "/partner/dashboard";
  if (role === "observer") return "/admin/leads";
  return "/admin/dashboard";
}

export interface AuthContextValue {
  user: User | null;
  loading: boolean;
  mfaSetupRequired: boolean;
  api: ApiClient;
  login: (door: LoginDoor, email: string, password: string) => Promise<LoginResponse>;
  completeMfaLogin: (challenge: string, code: string) => Promise<LoginResponse>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshUser: () => Promise<User | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  apiClientOverride,
  skipInitialLoad = false,
}: {
  children: ReactNode;
  apiClientOverride?: ApiClient;
  skipInitialLoad?: boolean;
}) {
  const { lang } = useI18n();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(!skipInitialLoad);
  const [mfaSetupRequired, setMfaSetupRequired] = useState<boolean>(false);

  const api = useMemo<ApiClient>(() => {
    if (apiClientOverride) return apiClientOverride;
    return createApiClient({
      getLang: () => lang,
      onUnauthorized: () => {
        setUser(null);
      },
      onMfaSetupRequired: () => {
        setMfaSetupRequired(true);
      },
    });
  }, [apiClientOverride, lang]);

  const refreshUser = useCallback(async (): Promise<User | null> => {
    try {
      const me = await api.get<{ user?: User } & Partial<User>>("/api/auth/me");
      const resolved = me.user ?? (me.id !== undefined ? (me as User) : null);
      setUser(resolved);
      setMfaSetupRequired(Boolean(resolved?.mfa_required && !resolved?.mfa_enabled));
      return resolved;
    } catch (err) {
      if (err instanceof ApiError && err.code === "mfa_setup_required") {
        setMfaSetupRequired(true);
        return null;
      }
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!skipInitialLoad) {
      void refreshUser();
    }
  }, [refreshUser, skipInitialLoad]);

  const login = useCallback(
    async (door: LoginDoor, email: string, password: string): Promise<LoginResponse> => {
      const resp = await api.post<LoginResponse>("/api/auth/login", {
        email,
        password,
        role: door,
      });
      if (resp.user) {
        setUser(resp.user);
        setMfaSetupRequired(Boolean(resp.mfa_setup_required || (resp.user.mfa_required && !resp.user.mfa_enabled)));
      }
      return resp;
    },
    [api],
  );

  const completeMfaLogin = useCallback(
    async (challenge: string, code: string): Promise<LoginResponse> => {
      const resp = await api.post<LoginResponse>("/api/auth/mfa/login", {
        challenge,
        code,
      });
      if (resp.user) {
        setUser(resp.user);
        setMfaSetupRequired(false);
      }
      return resp;
    },
    [api],
  );

  const logout = useCallback(async () => {
    try {
      await api.post("/api/auth/logout", {});
    } catch {
      // Session may already be expired; clear local state unconditionally.
    } finally {
      setUser(null);
      setMfaSetupRequired(false);
    }
  }, [api]);

  const logoutAll = useCallback(async () => {
    try {
      await api.post("/api/auth/logout-all", {});
    } finally {
      setUser(null);
      setMfaSetupRequired(false);
    }
  }, [api]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      mfaSetupRequired,
      api,
      login,
      completeMfaLogin,
      logout,
      logoutAll,
      refreshUser,
    }),
    [user, loading, mfaSetupRequired, api, login, completeMfaLogin, logout, logoutAll, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
