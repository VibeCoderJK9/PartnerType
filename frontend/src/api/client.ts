import { initialLanguage, translate } from "../i18n";

export const DEFAULT_TIMEOUT_MS = 30_000;

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  lang?: string;
}

export interface ApiClientConfig {
  baseUrl?: string;
  getLang?: () => string;
  onUnauthorized?: () => void;
  onMfaSetupRequired?: () => void;
  fetchImpl?: typeof fetch;
}

function isLoginPath(path: string): boolean {
  return path === "/api/auth/login" || path === "/api/auth/mfa/login";
}

export interface ApiClient {
  request<T>(method: string, path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  get<T>(path: string, opts?: RequestOptions): Promise<T>;
  post<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  patch<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  put<T>(path: string, body?: unknown, opts?: RequestOptions): Promise<T>;
  delete<T>(path: string, opts?: RequestOptions): Promise<T>;
}

export function createApiClient(config: ApiClientConfig = {}): ApiClient {
  const baseUrl = config.baseUrl ?? "";
  const fetchFn = config.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => window.fetch(input, init));

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: RequestOptions = {},
  ): Promise<T> {
    const lang = opts.lang ?? config.getLang?.() ?? initialLanguage();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Accept-Language": lang,
    };

    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    let timedOut = false;

    const onExternalAbort = () => controller.abort();
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    let res: Response;
    try {
      res = await fetchFn(baseUrl + path, {
        method,
        headers,
        credentials: "same-origin",
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch {
      if (timedOut) {
        throw new ApiError(translate(lang, "err_timeout"), 0, "timeout");
      }
      throw new ApiError(translate(lang, "err_no_connection"), 0, "network");
    } finally {
      window.clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onExternalAbort);
    }

    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      } else {
        return parsed as T;
      }
    } catch {
      data = {};
    }

    if (res.status === 401 && !isLoginPath(path)) {
      config.onUnauthorized?.();
      throw new ApiError(translate(lang, "err_session_expired"), 401, "unauthorized");
    }

    if (!res.ok) {
      const code = typeof data.code === "string" ? data.code : undefined;
      if (res.status === 403 && code === "mfa_setup_required") {
        config.onMfaSetupRequired?.();
      }
      const message =
        typeof data.error === "string" && data.error.length > 0
          ? data.error
          : translate(lang, "err_server_status", { status: res.status });
      throw new ApiError(message, res.status, code);
    }

    return data as T;
  }

  return {
    request,
    get: <T,>(path: string, opts?: RequestOptions) => request<T>("GET", path, undefined, opts),
    post: <T,>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("POST", path, body ?? {}, opts),
    patch: <T,>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PATCH", path, body ?? {}, opts),
    put: <T,>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PUT", path, body ?? {}, opts),
    delete: <T,>(path: string, opts?: RequestOptions) => request<T>("DELETE", path, undefined, opts),
  };
}
