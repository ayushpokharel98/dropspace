import axios, {
    AxiosHeaders,
    type AxiosRequestConfig,
    type InternalAxiosRequestConfig
} from "axios";
import type { TokenResponse } from "../types/Auth"

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;


if (!API_BASE_URL) {
    throw new Error("VITE_API_BASE_URL is not configured")
}

declare module "axios" {
    interface AxiosRequestConfig {
        _retry?: boolean;
        _accessTokenUsed?: string | null;
    }
}

let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;


const accessTokenListeners = new Set<(token: string | null) => void>();

export function setAccessToken(token: string | null) {
    accessToken = token;

    accessTokenListeners.forEach((listener) => {
        listener(token);
    });
};

export function getAccessToken() {
    return accessToken;
}

export function subscribeToAccessToken(listener: (token: string | null) => void) {
    accessTokenListeners.add(listener);
    listener(accessToken);

    return () => {
        accessTokenListeners.delete(listener);
    }
}

const publicApi = axios.create({
    baseURL: API_BASE_URL,
    withCredentials: true,
    headers: {
        "Content-Type": "application/json"
    },
});

const api = axios.create({
    baseURL: API_BASE_URL,
    withCredentials: true,
    headers: {
        "Content-Type": "application/json"
    },
});

function getCsrfToken(): string | null {
    const cookie = document.cookie.split("; ").find((item) => item.startsWith("csrftoken="));

    if (!cookie) return null;

    return decodeURIComponent(
        cookie.substring("csrftoken=".length),
    );
};

export async function initializeCsrf(): Promise<void> {
    if (getCsrfToken()) return;

    await publicApi.get("/auth/csrf/");
}

async function addCsrfHeader(
    config: AxiosRequestConfig,
): Promise<AxiosRequestConfig> {
    const preparedConfig = { ...config };
    const method = (preparedConfig.method ?? "GET").toUpperCase();

    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        await initializeCsrf();

        const csrfToken = getCsrfToken();

        preparedConfig.headers = AxiosHeaders.from(
            preparedConfig.headers as AxiosHeaders | undefined
        );

        if (csrfToken) {
            preparedConfig.headers.set("X-CSRFToken", csrfToken);
        }
    }

    return preparedConfig;
}

export async function publicApiFetch<T>(
    url: string,
    config: AxiosRequestConfig = {},
): Promise<T> {
    const preparedConfig = await addCsrfHeader(config);

    const response = await publicApi.request<T>({
        ...preparedConfig,
        url
    });
    
   
    return response.data;
}

export async function refreshAccessToken(): Promise<string | null> {
    if (refreshPromise) {
        return refreshPromise;
    }

    refreshPromise = (async () => {
        try {
            await initializeCsrf();
            const csrfToken = getCsrfToken();

            const response = await publicApi.post<TokenResponse>("/auth/refresh/", {}, {
                headers: csrfToken ? { "X-CSRFToken": csrfToken } : {},
            });

            setAccessToken(response.data.access);

            return response.data.access;
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 401) {
                setAccessToken(null);
                return null;
            }
            throw error;
        } finally {
            refreshPromise = null;
        }
    })();

    return refreshPromise;
}

api.interceptors.request.use(
    (config: InternalAxiosRequestConfig) => {
        config._accessTokenUsed = accessToken;

        if (accessToken) {
            config.headers.set(
                "Authorization",
                `Bearer ${accessToken}`
            );
        }

        return config;
    }
)

api.interceptors.response.use(
    (response) => response,
    async (error) => {
        const originalRequest = error.config;

        if (
            !axios.isAxiosError(error) ||
            error.response?.status !== 401 ||
            !originalRequest ||
            originalRequest._retry
        ) {
            return Promise.reject(error);
        }

        originalRequest._retry = true;

        if (accessToken && accessToken !== originalRequest._accessTokenUsed) {
            return api(originalRequest);
        }

        try {
            const newAccessToken = await refreshAccessToken();

            if (!newAccessToken) {
                return Promise.reject(error);
            }

            originalRequest.headers = AxiosHeaders.from(
                originalRequest.headers as AxiosHeaders | undefined
            );

            originalRequest.headers.set(
                "Authorization",
                `Bearer ${newAccessToken}`
            );

            return api(originalRequest);
        } catch (refreshError) {
            return Promise.reject(refreshError);
        }
    }
)

export async function apiFetch<T>(
    url: string,
    config: AxiosRequestConfig = {},
): Promise<T> {
    const response = await api.request<T>({
        ...config,
        url
    })

    return response.data;
}