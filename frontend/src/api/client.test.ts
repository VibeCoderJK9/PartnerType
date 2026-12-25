import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient } from "./client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Typed ApiClient", () => {
  it("sends same-origin credentials, JSON content type, and Accept-Language", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    const client = createApiClient({
      getLang: () => "pl",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const data = await client.post<{ ok: boolean }>("/api/leads", { company: "Acme" });
    expect(data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/leads");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      "Accept-Language": "pl",
    });
    expect(init.body).toBe(JSON.stringify({ company: "Acme" }));
  });

  it("triggers onUnauthorized for 401 on protected routes, but not on login routes", async () => {
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn(async () => jsonResponse({ error: "Invalid credentials" }, 401));
    const client = createApiClient({
      getLang: () => "en",
      onUnauthorized,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.post("/api/auth/login", { email: "a@b.c", password: "x" })).rejects.toMatchObject({
      status: 401,
      message: "Invalid credentials",
    });
    expect(onUnauthorized).not.toHaveBeenCalled();

    await expect(client.get("/api/leads")).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("signals mfa_setup_required on 403 and preserves server error code", async () => {
    const onMfa = vi.fn();
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: "Turn on MFA", code: "mfa_setup_required" }, 403),
    );
    const client = createApiClient({
      getLang: () => "en",
      onMfaSetupRequired: onMfa,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.get("/api/leads")).rejects.toMatchObject({
      status: 403,
      code: "mfa_setup_required",
      message: "Turn on MFA",
    });
    expect(onMfa).toHaveBeenCalledTimes(1);
  });

  it("aborts slow requests with a localized timeout error", async () => {
    const fetchMock = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        }),
    );
    const client = createApiClient({
      getLang: () => "en",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(client.get("/api/slow", { timeoutMs: 20 })).rejects.toMatchObject({
      code: "timeout",
    });
  });
});
