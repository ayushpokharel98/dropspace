import { beforeEach, describe, expect, it, vi } from "vitest";
import axios from "axios";

describe("api token refresh and CSRF handling", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    document.cookie = "csrftoken=test-csrf-token";
  });

  it("deduplicates concurrent refreshAccessToken calls", async () => {
    let postCalls = 0;
    const postSpy = vi.fn().mockImplementation(async () => {
      postCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { data: { access: "new-access-jwt" } };
    });

    vi.spyOn(axios, "create").mockReturnValue({
      post: postSpy,
      get: vi.fn().mockResolvedValue({ data: {} }),
      request: vi.fn().mockResolvedValue({ data: {} }),
      interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
      },
    } as never);

    const apiMod = await import("../../services/api");
    const [t1, t2, t3] = await Promise.all([
      apiMod.refreshAccessToken(),
      apiMod.refreshAccessToken(),
      apiMod.refreshAccessToken(),
    ]);

    expect(postCalls).toBe(1);
    expect(t1).toBe("new-access-jwt");
    expect(t2).toBe("new-access-jwt");
    expect(t3).toBe("new-access-jwt");
    expect(apiMod.getAccessToken()).toBe("new-access-jwt");
    expect(postSpy).toHaveBeenCalledWith(
      "/auth/refresh/",
      {},
      expect.objectContaining({
        headers: { "X-CSRFToken": "test-csrf-token" },
      }),
    );
  });

  it("attaches X-CSRFToken header on state-changing apiFetch calls", async () => {
    const requestSpy = vi.fn().mockResolvedValue({ data: { ok: true } });
    vi.spyOn(axios, "create").mockReturnValue({
      post: vi.fn(),
      get: vi.fn(),
      request: requestSpy,
      interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
      },
    } as never);

    const apiMod = await import("../../services/api");
    await apiMod.apiFetch("/drive/folders/", {
      method: "POST",
      data: { name: "Test" },
    });

    const callArg = requestSpy.mock.calls[0][0];
    expect(callArg.headers.get("X-CSRFToken")).toBe("test-csrf-token");
  });
});
