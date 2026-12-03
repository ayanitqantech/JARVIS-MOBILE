import { getFreshIdToken } from "./authRepository";

export type ApiFetchFn = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

let customFetchForTests: ApiFetchFn | null = null;
let customTokenProviderForTests: (() => Promise<string>) | null = null;

export function setApiClientFetchForTests(fetcher: ApiFetchFn | null): void {
  customFetchForTests = fetcher;
}

export function setApiClientTokenProviderForTests(
  provider: (() => Promise<string>) | null
): void {
  customTokenProviderForTests = provider;
}

export function getApiBaseUrl(): string {
  try {
    const metaEnv = (
      import.meta as unknown as { env?: Record<string, string | undefined> }
    )?.env;
    const raw = (metaEnv?.VITE_API_BASE_URL || "").trim();
    return raw.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

async function resolveBearerToken(forceRefresh = false): Promise<string> {
  if (customTokenProviderForTests) {
    return await customTokenProviderForTests();
  }
  return await getFreshIdToken(forceRefresh);
}

export async function apiFetch(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const fetcher: ApiFetchFn = customFetchForTests || fetch;
  const url = resolveApiUrl(path);

  const buildHeaders = (token: string): Headers => {
    const headers = new Headers(init.headers);
    if (!headers.has("Authorization") && token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    if (
      init.body &&
      typeof init.body === "string" &&
      !headers.has("Content-Type")
    ) {
      headers.set("Content-Type", "application/json");
    }
    return headers;
  };

  const token = await resolveBearerToken(false);
  const response = await fetcher(url, {
    ...init,
    headers: buildHeaders(token),
  });

  if (
    response.status === 401 &&
    !customTokenProviderForTests &&
    !init.signal?.aborted
  ) {
    try {
      const refreshedToken = await resolveBearerToken(true);
      if (refreshedToken && refreshedToken !== token) {
        return await fetcher(url, {
          ...init,
          headers: buildHeaders(refreshedToken),
        });
      }
    } catch {
      // Return original 401 response if token refresh fails
    }
  }

  return response;
}

export async function parseApiErrorResponse(
  res: Response,
  fallbackMessage: string
): Promise<{
  message: string;
  errorType: "auth" | "quota" | "model" | "network" | "unsupported" | "other";
  statusCode: number;
}> {
  let message = fallbackMessage;
  let errorType: "auth" | "quota" | "model" | "network" | "unsupported" | "other" =
    res.status === 401 || res.status === 403
      ? "auth"
      : res.status === 429
        ? "quota"
        : res.status === 404
          ? "model"
          : res.status === 400
            ? "unsupported"
            : "other";

  try {
    const data = (await res.json()) as {
      error?: string;
      message?: string;
      errorType?: string;
    };
    if (typeof data?.error === "string" && data.error.trim()) {
      message = data.error.trim();
    } else if (typeof data?.message === "string" && data.message.trim()) {
      message = data.message.trim();
    }
    if (
      data?.errorType === "auth" ||
      data?.errorType === "quota" ||
      data?.errorType === "model" ||
      data?.errorType === "network" ||
      data?.errorType === "unsupported" ||
      data?.errorType === "other"
    ) {
      errorType = data.errorType;
    }
  } catch {
    // ignore non-JSON error body
  }

  return {
    message,
    errorType,
    statusCode: res.status,
  };
}
