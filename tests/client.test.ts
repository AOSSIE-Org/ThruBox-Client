import { describe, it, expect, vi, beforeEach } from "vitest";
import { RelayClient } from "../src/client";
import {
  RelayError,
  RelayNetworkError,
  RelayNotFoundError,
  RelayRateLimitError,
  RelayPayloadTooLargeError,
  RelayUnauthorizedError,
} from "../src/errors";

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function textResponse(text: string, status: number, headers?: Record<string, string>): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain", ...headers },
  });
}

function message(id: string, seq: number) {
  return { id, seq, to: "0x1", from: "0x2", payload: "p", createdAt: "t", expiresAt: null };
}

describe("RelayClient", () => {
  let client: RelayClient;

  beforeEach(() => {
    vi.resetAllMocks();
    client = new RelayClient("http://localhost:3000", { retries: 0 });
  });

  // --- send() ---

  describe("send()", () => {
    it("should send a message and return the stored message", async () => {
      const mockMessage = {
        id: "abc-123",
        to: "0xRecipient",
        from: "0xSender",
        payload: "encrypted_data",
        createdAt: "2025-01-01T00:00:00Z",
        expiresAt: "2025-01-08T00:00:00Z",
      };

      mockFetch.mockResolvedValueOnce(jsonResponse(mockMessage, 201));

      const result = await client.send({
        to: "0xRecipient",
        from: "0xSender",
        payload: "encrypted_data",
      });

      expect(result).toEqual(mockMessage);
      expect(mockFetch).toHaveBeenCalledOnce();

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe("http://localhost:3000/api/messages");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({
        to: "0xRecipient",
        from: "0xSender",
        payload: "encrypted_data",
      });
    });

    it("should throw RelayPayloadTooLargeError on 413", async () => {
      mockFetch.mockResolvedValueOnce(textResponse("payload too large", 413));

      await expect(
        client.send({ to: "0x1", from: "0x2", payload: "huge_data" }),
      ).rejects.toThrow(RelayPayloadTooLargeError);
    });
  });

  // --- receive() ---

  describe("receive()", () => {
    it("should fetch messages for an address", async () => {
      const mockMessages = [
        {
          id: "msg-1",
          to: "0xWallet",
          from: "0xSender",
          payload: "data1",
          createdAt: "2025-01-01T00:00:00Z",
          expiresAt: null,
        },
      ];

      mockFetch.mockResolvedValueOnce(jsonResponse(mockMessages));

      const result = await client.receive("0xWallet");

      expect(result).toEqual(mockMessages);
      expect(mockFetch.mock.calls[0][0]).toBe(
        "http://localhost:3000/api/messages/0xWallet",
      );
    });

    it("should return empty array when no messages exist", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse([]));

      const result = await client.receive("0xEmpty");
      expect(result).toEqual([]);
    });

    it("should encode address in URL", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse([]));

      await client.receive("addr with spaces");

      expect(mockFetch.mock.calls[0][0]).toBe(
        "http://localhost:3000/api/messages/addr%20with%20spaces",
      );
    });

    it("should pass after and limit as query parameters", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse([]));

      await client.receive("0xWallet", { after: 42, limit: 100 });

      expect(mockFetch.mock.calls[0][0]).toBe(
        "http://localhost:3000/api/messages/0xWallet?after=42&limit=100",
      );
    });

    it("should send after=0 rather than dropping it", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse([]));

      await client.receive("0xWallet", { after: 0 });

      expect(mockFetch.mock.calls[0][0]).toBe(
        "http://localhost:3000/api/messages/0xWallet?after=0",
      );
    });
  });

  // --- health() ---

  describe("health()", () => {
    it("should return server health status", async () => {
      const mockHealth = { status: "ok", timestamp: "2025-01-01T00:00:00Z" };
      mockFetch.mockResolvedValueOnce(jsonResponse(mockHealth));

      const result = await client.health();

      expect(result).toEqual(mockHealth);
      expect(mockFetch.mock.calls[0][0]).toBe("http://localhost:3000/health");
    });
  });

  // --- Error handling ---

  describe("error handling", () => {
    it("should throw RelayUnauthorizedError on 401", async () => {
      mockFetch.mockResolvedValueOnce(textResponse("unauthorized", 401));

      await expect(client.receive("0x1")).rejects.toThrow(
        RelayUnauthorizedError,
      );
    });

    it("should throw RelayRateLimitError on 429 with Retry-After", async () => {
      mockFetch.mockResolvedValueOnce(
        textResponse("rate limited", 429, { "Retry-After": "30" }),
      );

      expect.assertions(2);
      try {
        await client.receive("0x1");
      } catch (e) {
        expect(e).toBeInstanceOf(RelayRateLimitError);
        expect((e as RelayRateLimitError).retryAfter).toBe(30);
      }
    });

    it("should throw RelayNotFoundError on 404", async () => {
      mockFetch.mockResolvedValueOnce(textResponse("not found", 404));

      await expect(client.receive("0xWallet")).rejects.toThrow("not found");
    });

    it("should throw RelayError on other 4xx errors", async () => {
      mockFetch.mockResolvedValueOnce(textResponse("bad request", 400));

      await expect(client.receive("0x1")).rejects.toThrow(RelayError);
    });

    it("should handle timeout cancellation (AbortError)", async () => {
      const abortError = new DOMException("The operation was aborted", "AbortError");
      mockFetch.mockRejectedValueOnce(abortError);

      await expect(client.receive("0x1")).rejects.toThrow(/Request timed out/);
    });

    it("should throw RelayNetworkError on fetch failure", async () => {
      mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));

      await expect(client.receive("0x1")).rejects.toThrow(RelayNetworkError);
    });
  });

  // --- Retry logic ---

  describe("retry logic", () => {
    it("should retry on 5xx errors with exponential backoff", async () => {
      vi.useFakeTimers();
      const mathRandomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5); // jitter = 500ms
      try {
        const retryClient = new RelayClient("http://localhost:3000", {
          retries: 2,
        });

        const mockMessages = [{ id: "1", to: "0x1", from: "0x2", payload: "p", createdAt: "t", expiresAt: null }];

        // Fail twice, succeed on third
        mockFetch
          .mockResolvedValueOnce(textResponse("server error", 500))
          .mockResolvedValueOnce(textResponse("server error", 502))
          .mockResolvedValueOnce(jsonResponse(mockMessages));

        const promise = retryClient.receive("0x1");
        
        // 1st attempt fails, waits 1000ms (delay) + 500ms (jitter)
        await vi.advanceTimersByTimeAsync(1550);
        // 2nd attempt fails, waits 2000ms (delay) + 500ms (jitter)
        await vi.advanceTimersByTimeAsync(2550);

        const result = await promise;
        expect(result).toEqual(mockMessages);
        expect(mockFetch).toHaveBeenCalledTimes(3);
      } finally {
        mathRandomSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it("should NOT retry on 4xx errors", async () => {
      const retryClient = new RelayClient("http://localhost:3000", {
        retries: 2,
      });

      mockFetch.mockResolvedValueOnce(textResponse("bad request", 400));

      await expect(retryClient.receive("0x1")).rejects.toThrow(RelayError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("send() retry (retrySend)", () => {
    const params = { to: "0x1", from: "0x2", payload: "p" };

    function abortError(): DOMException {
      return new DOMException("The operation was aborted", "AbortError");
    }

    it("does not retry send() by default, even with retries set", async () => {
      const retryClient = new RelayClient("http://localhost:3000", { retries: 2 });
      mockFetch.mockResolvedValueOnce(textResponse("unavailable", 503));

      await expect(retryClient.send(params)).rejects.toThrow(RelayError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("does not retry a timed-out send() by default", async () => {
      const retryClient = new RelayClient("http://localhost:3000", { retries: 2 });
      mockFetch.mockRejectedValueOnce(abortError());

      await expect(retryClient.send(params)).rejects.toThrow(RelayNetworkError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("retries send() on 503 with backoff when retrySend is true", async () => {
      vi.useFakeTimers();
      const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5); // jitter = 500ms
      try {
        const retryClient = new RelayClient("http://localhost:3000", {
          retries: 2,
          retrySend: true,
        });
        mockFetch
          .mockResolvedValueOnce(textResponse("unavailable", 503))
          .mockResolvedValueOnce(jsonResponse(message("abc", 1), 201));

        const promise = retryClient.send(params);
        await vi.advanceTimersByTimeAsync(1550); // 1000ms backoff + 500ms jitter

        await expect(promise).resolves.toEqual(message("abc", 1));
        expect(mockFetch).toHaveBeenCalledTimes(2);
        // The retry repeats the same POST with the same body.
        expect(mockFetch.mock.calls[1][1].method).toBe("POST");
        expect(mockFetch.mock.calls[1][1].body).toBe(mockFetch.mock.calls[0][1].body);
      } finally {
        randomSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it("retries send() after a timeout when retrySend is true", async () => {
      vi.useFakeTimers();
      const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
      try {
        const retryClient = new RelayClient("http://localhost:3000", {
          retries: 1,
          retrySend: true,
        });
        mockFetch
          .mockRejectedValueOnce(abortError())
          .mockResolvedValueOnce(jsonResponse(message("abc", 1), 201));

        const promise = retryClient.send(params);
        await vi.advanceTimersByTimeAsync(1550);

        await expect(promise).resolves.toEqual(message("abc", 1));
        expect(mockFetch).toHaveBeenCalledTimes(2);
        // The retry repeats the same POST with the same body.
        expect(mockFetch.mock.calls[1][1].method).toBe("POST");
        expect(mockFetch.mock.calls[1][1].body).toBe(mockFetch.mock.calls[0][1].body);
      } finally {
        randomSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it("gives up after `retries` attempts and throws the last error", async () => {
      vi.useFakeTimers();
      const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
      try {
        const retryClient = new RelayClient("http://localhost:3000", {
          retries: 1,
          retrySend: true,
        });
        mockFetch
          .mockResolvedValueOnce(textResponse("bad gateway", 502))
          .mockResolvedValueOnce(textResponse("unavailable", 503));

        const promise = retryClient.send(params);
        const assertion = expect(promise).rejects.toMatchObject({ statusCode: 503 });
        await vi.advanceTimersByTimeAsync(1550);
        await assertion;
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally {
        randomSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it.each([
      [401, RelayUnauthorizedError, textResponse("unauthorized", 401)],
      [413, RelayPayloadTooLargeError, textResponse("too large", 413)],
      [429, RelayRateLimitError, textResponse("slow down", 429, { "Retry-After": "5" })],
    ])("does not retry send() on %i even when retrySend is true", async (_status, ErrorClass, response) => {
      const retryClient = new RelayClient("http://localhost:3000", {
        retries: 2,
        retrySend: true,
      });
      mockFetch.mockResolvedValueOnce(response);

      await expect(retryClient.send(params)).rejects.toThrow(ErrorClass);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    // A response whose headers arrived but whose body read fails (e.g. the
    // request timeout aborts a stalled body).
    function brokenBodyResponse(status: number): Response {
      return {
        ok: false,
        status,
        headers: new Headers(),
        text: () => Promise.reject(new DOMException("The operation was aborted", "AbortError")),
        json: () => Promise.reject(new DOMException("The operation was aborted", "AbortError")),
      } as unknown as Response;
    }

    it.each([
      [400, RelayError],
      [404, RelayNotFoundError],
    ])(
      "keeps a %i terminal when reading its body fails, even when retrySend is true",
      async (status, ErrorClass) => {
        const retryClient = new RelayClient("http://localhost:3000", {
          retries: 2,
          retrySend: true,
        });
        mockFetch.mockResolvedValueOnce(brokenBodyResponse(status));

        const error = await retryClient.send(params).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ErrorClass);
        expect(error).toMatchObject({ statusCode: status });
        expect(mockFetch).toHaveBeenCalledTimes(1);
      },
    );

    it("does not retry send() when retrySend is true but retries is 0", async () => {
      const retryClient = new RelayClient("http://localhost:3000", {
        retries: 0,
        retrySend: true,
      });
      mockFetch.mockResolvedValueOnce(textResponse("unavailable", 503));

      await expect(retryClient.send(params)).rejects.toThrow(RelayError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  // --- API Key ---

  describe("API key", () => {
    it("should include X-API-Key header when configured", async () => {
      const authClient = new RelayClient("http://localhost:3000", {
        apiKey: "my-secret-key",
        retries: 0,
      });

      mockFetch.mockResolvedValueOnce(jsonResponse([]));

      await authClient.receive("0x1");

      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers["X-API-Key"]).toBe("my-secret-key");
    });

    it("should NOT include X-API-Key header when not configured", async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse([]));

      await client.receive("0x1");

      const headers = mockFetch.mock.calls[0][1].headers;
      expect(headers["X-API-Key"]).toBeUndefined();
    });
  });

  // --- poll() ---

  describe("poll()", () => {
    it("should call callback with messages and stop when stop() is called", async () => {
      vi.useFakeTimers();

      try {
        const mockMessages = [
          { id: "1", to: "0x1", from: "0x2", payload: "p", createdAt: "t", expiresAt: null },
        ];

        // Return a fresh Response each call (Response body can only be consumed once)
        mockFetch.mockImplementation(() =>
          Promise.resolve(jsonResponse(mockMessages)),
        );

        const callback = vi.fn();
        const stop = client.poll("0x1", callback, { intervalMs: 1000 });

        // Flush the first immediate poll (microtask)
        await vi.advanceTimersByTimeAsync(50);

        expect(callback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith(mockMessages);

        // Advance past the interval to trigger second poll + flush
        await vi.advanceTimersByTimeAsync(1050);

        expect(callback).toHaveBeenCalledTimes(2);

        // Stop polling
        stop();

        // Advance again — should NOT trigger another poll
        await vi.advanceTimersByTimeAsync(3000);
        expect(callback).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should not send a cursor when after is not set", async () => {
      vi.useFakeTimers();

      try {
        mockFetch.mockImplementation(() =>
          Promise.resolve(jsonResponse([message("a", 7)])),
        );

        const stop = client.poll("0x1", vi.fn(), { intervalMs: 1000 });
        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(mockFetch).toHaveBeenCalledTimes(2);
        for (const [url] of mockFetch.mock.calls) {
          expect(url).toBe("http://localhost:3000/api/messages/0x1");
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it("should advance the cursor past messages the callback handled", async () => {
      vi.useFakeTimers();

      try {
        const pages = [[message("a", 3), message("b", 5)], []];
        mockFetch.mockImplementation(() =>
          Promise.resolve(jsonResponse(pages.shift() ?? [])),
        );

        const callback = vi.fn();
        const stop = client.poll("0x1", callback, { intervalMs: 1000, after: 2 });

        await vi.advanceTimersByTimeAsync(50);
        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(mockFetch.mock.calls[0][0]).toBe(
          "http://localhost:3000/api/messages/0x1?after=2",
        );
        expect(mockFetch.mock.calls[1][0]).toBe(
          "http://localhost:3000/api/messages/0x1?after=5",
        );
        expect(callback).toHaveBeenNthCalledWith(1, [message("a", 3), message("b", 5)]);
        expect(callback).toHaveBeenNthCalledWith(2, []);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should redeliver messages when the callback rejects", async () => {
      vi.useFakeTimers();

      try {
        mockFetch.mockImplementation(() =>
          Promise.resolve(jsonResponse([message("a", 4)])),
        );

        const failure = new Error("could not save");
        const callback = vi
          .fn()
          .mockRejectedValueOnce(failure)
          .mockResolvedValue(undefined);
        const onError = vi.fn();
        const stop = client.poll("0x1", callback, {
          intervalMs: 1000,
          after: 0,
          onError,
        });

        await vi.advanceTimersByTimeAsync(50);
        await vi.advanceTimersByTimeAsync(1050);
        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(onError).toHaveBeenCalledWith(failure);
        // The first attempt failed, so the second poll asks for the same
        // messages again; only after it succeeds does the cursor move.
        expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
          "http://localhost:3000/api/messages/0x1?after=0",
          "http://localhost:3000/api/messages/0x1?after=0",
          "http://localhost:3000/api/messages/0x1?after=4",
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should keep polling after a synchronous callback error", async () => {
      vi.useFakeTimers();

      try {
        mockFetch.mockImplementation(() => Promise.resolve(jsonResponse([])));

        const callback = vi.fn().mockImplementationOnce(() => {
          throw new Error("boom");
        });
        const onError = vi.fn();
        const stop = client.poll("0x1", callback, { intervalMs: 1000, onError });

        await vi.advanceTimersByTimeAsync(50);
        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(onError).toHaveBeenCalledOnce();
        expect(callback).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should keep polling when onError itself throws", async () => {
      vi.useFakeTimers();
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      try {
        mockFetch
          .mockRejectedValueOnce(new Error("network down"))
          .mockImplementation(() => Promise.resolve(jsonResponse([])));

        const onError = vi.fn(() => {
          throw new Error("handler bug");
        });
        const callback = vi.fn();
        const stop = client.poll("0x1", callback, { intervalMs: 1000, onError });

        await vi.advanceTimersByTimeAsync(50);
        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(onError).toHaveBeenCalledOnce();
        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(callback).toHaveBeenCalledOnce();
      } finally {
        consoleError.mockRestore();
        vi.useRealTimers();
      }
    });

    it("should advance the cursor even if the callback empties the array", async () => {
      vi.useFakeTimers();

      try {
        const pages = [[message("a", 3), message("b", 5)], []];
        mockFetch.mockImplementation(() =>
          Promise.resolve(jsonResponse(pages.shift() ?? [])),
        );

        const callback = vi.fn((msgs: unknown[]) => {
          msgs.length = 0;
        });
        const stop = client.poll("0x1", callback, { intervalMs: 1000, after: 0 });

        await vi.advanceTimersByTimeAsync(50);
        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(mockFetch.mock.calls[1][0]).toBe(
          "http://localhost:3000/api/messages/0x1?after=5",
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("should wait for a pending async callback before polling again", async () => {
      vi.useFakeTimers();

      try {
        mockFetch.mockImplementation(() =>
          Promise.resolve(jsonResponse([message("a", 4)])),
        );

        let finish: () => void = () => {};
        const callback = vi
          .fn()
          .mockImplementationOnce(
            () => new Promise<void>((resolve) => (finish = resolve)),
          )
          .mockResolvedValue(undefined);
        const stop = client.poll("0x1", callback, { intervalMs: 1000, after: 0 });

        await vi.advanceTimersByTimeAsync(50);
        // Well past the interval, but the first callback is still running.
        await vi.advanceTimersByTimeAsync(3000);
        expect(mockFetch).toHaveBeenCalledOnce();

        finish();
        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(mockFetch.mock.calls[1][0]).toBe(
          "http://localhost:3000/api/messages/0x1?after=4",
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("should reject an invalid cursor", () => {
      expect(() => client.poll("0x1", vi.fn(), { after: -1 })).toThrow();
      expect(() => client.poll("0x1", vi.fn(), { after: 1.5 })).toThrow();
    });
  });

  // --- Validation & URL handling ---

  describe("validation and URL handling", () => {
    it("should strip trailing slashes from base URL", async () => {
      const slashClient = new RelayClient("http://localhost:3000///", {
        retries: 0,
      });
      mockFetch.mockResolvedValueOnce(jsonResponse({ status: "ok" }));
      await slashClient.health();
      expect(mockFetch.mock.calls[0][0]).toBe("http://localhost:3000/health");
    });

    it("should throw on invalid URL protocol", () => {
      expect(() => new RelayClient("ftp://localhost")).toThrow("Invalid base URL");
    });

    it("should throw on invalid timeout or retries", () => {
      expect(() => new RelayClient("http://localhost", { timeout: -1 })).toThrow("Timeout must be a positive");
      expect(() => new RelayClient("http://localhost", { retries: -1 })).toThrow("Retries must be a non-negative integer");
    });
  });
});
