import { describe, it, expect, vi, beforeEach } from "vitest";
import { RelayClient } from "../src/client";
import {
  RelayError,
  RelayNetworkError,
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

  // --- Response parsing & HTTP 204 ---

  describe("response parsing", () => {
    it("should parse and return valid JSON on HTTP 200", async () => {
      const payload = [message("msg-1", 1)];
      mockFetch.mockResolvedValueOnce(jsonResponse(payload, 200));

      const result = await client.receive("0x1");

      expect(result).toEqual(payload);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("should throw RelayError (not RelayNetworkError) on malformed JSON with HTTP 200", async () => {
      mockFetch.mockResolvedValueOnce(
        new Response("{invalid json", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

      expect.assertions(5);
      try {
        await client.receive("0x1");
      } catch (e) {
        expect(e).toBeInstanceOf(RelayError);
        expect(e).not.toBeInstanceOf(RelayNetworkError);
        expect((e as RelayError).statusCode).toBe(200);
        expect((e as RelayError).cause).toBeInstanceOf(SyntaxError);
        expect((e as RelayError).message).toContain("HTTP 200");
      }
    });

    it("should preserve HTTP 201 status code when 201 body is invalid JSON", async () => {
      mockFetch.mockResolvedValueOnce(
        new Response("not json", {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      );

      expect.assertions(3);
      try {
        await client.send({ to: "0x1", from: "0x2", payload: "data" });
      } catch (e) {
        expect(e).toBeInstanceOf(RelayError);
        expect(e).not.toBeInstanceOf(RelayNetworkError);
        expect((e as RelayError).statusCode).toBe(201);
      }
    });

    it("should classify HTML error page on HTTP 200 as RelayError without retrying", async () => {
      const retryClient = new RelayClient("http://localhost:3000", {
        retries: 3,
      });

      mockFetch.mockImplementation(() =>
        Promise.resolve(
          new Response("<html><body>502 Bad Gateway</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        ),
      );

      expect.assertions(5);
      try {
        await retryClient.receive("0x1");
      } catch (e) {
        expect(e).toBeInstanceOf(RelayError);
        expect(e).not.toBeInstanceOf(RelayNetworkError);
        expect((e as RelayError).statusCode).toBe(200);
        expect((e as RelayError).cause).toBeInstanceOf(SyntaxError);
      }
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("should classify empty body on HTTP 200 as RelayError without retrying", async () => {
      const retryClient = new RelayClient("http://localhost:3000", {
        retries: 2,
      });

      mockFetch.mockImplementation(() =>
        Promise.resolve(
          new Response("", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );

      expect.assertions(5);
      try {
        await retryClient.receive("0x1");
      } catch (e) {
        expect(e).toBeInstanceOf(RelayError);
        expect(e).not.toBeInstanceOf(RelayNetworkError);
        expect((e as RelayError).statusCode).toBe(200);
        expect((e as RelayError).cause).toBeInstanceOf(SyntaxError);
      }
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("should return undefined on HTTP 204 without calling response.json()", async () => {
      const response = new Response(null, { status: 204 });
      const jsonSpy = vi.spyOn(response, "json");
      mockFetch.mockResolvedValueOnce(response);

      const result = await client.receive("0x1");

      expect(result).toBeUndefined();
      expect(jsonSpy).not.toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("should support optional non-enumerable cause on RelayError", () => {
      const withoutCause = new RelayError("plain", 400);
      expect(withoutCause.cause).toBeUndefined();
      expect("cause" in withoutCause).toBe(false);

      const rootCause = new SyntaxError("bad json");
      const withCause = new RelayError("wrapped", 200, { cause: rootCause });
      expect(withCause.cause).toBe(rootCause);
      expect(Object.keys(withCause)).not.toContain("cause");
      expect(Object.getOwnPropertyDescriptor(withCause, "cause")?.enumerable).toBe(false);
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

    it("should NOT retry on malformed JSON in 2xx responses", async () => {
      const retryClient = new RelayClient("http://localhost:3000", {
        retries: 3,
      });

      mockFetch.mockImplementation(() =>
        Promise.resolve(
          new Response("{bad json", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );

      expect.assertions(4);
      try {
        await retryClient.receive("0x1");
      } catch (e) {
        expect(e).toBeInstanceOf(RelayError);
        expect(e).not.toBeInstanceOf(RelayNetworkError);
        expect((e as RelayError).statusCode).toBe(200);
      }
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("should retry genuine network failures and throw RelayNetworkError after retries", async () => {
      vi.useFakeTimers();
      const mathRandomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
      try {
        const retryClient = new RelayClient("http://localhost:3000", {
          retries: 2,
        });

        mockFetch.mockRejectedValue(new TypeError("Failed to fetch"));

        const promise = retryClient.receive("0x1");
        const assertion = expect(promise).rejects.toThrow(RelayNetworkError);

        // 1st attempt fails -> waits 1500ms; 2nd attempt fails -> waits 2500ms
        await vi.advanceTimersByTimeAsync(1550);
        await vi.advanceTimersByTimeAsync(2550);

        await assertion;
        expect(mockFetch).toHaveBeenCalledTimes(3);
      } finally {
        mathRandomSpy.mockRestore();
        vi.useRealTimers();
      }
    });

    it("should still retry when response body reading aborts with AbortError", async () => {
      vi.useFakeTimers();
      const mathRandomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
      try {
        const retryClient = new RelayClient("http://localhost:3000", {
          retries: 1,
        });

        const abortingResponse = {
          ok: true,
          status: 200,
          json: vi.fn().mockRejectedValueOnce(new DOMException("Aborted", "AbortError")),
        } as unknown as Response;

        const payload = [message("1", 1)];
        mockFetch
          .mockResolvedValueOnce(abortingResponse)
          .mockResolvedValueOnce(jsonResponse(payload));

        const promise = retryClient.receive("0x1");
        await vi.advanceTimersByTimeAsync(1550);

        const result = await promise;
        expect(result).toEqual(payload);
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally {
        mathRandomSpy.mockRestore();
        vi.useRealTimers();
      }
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

    it("should report RelayError without retrying or advancing cursor on malformed 2xx JSON", async () => {
      vi.useFakeTimers();

      try {
        const retryClient = new RelayClient("http://localhost:3000", { retries: 2 });
        mockFetch
          .mockResolvedValueOnce(
            new Response("{bad json", {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          )
          .mockImplementation(() => Promise.resolve(jsonResponse([message("a", 4)])));

        const callback = vi.fn();
        const onError = vi.fn();
        const stop = retryClient.poll("0x1", callback, {
          intervalMs: 1000,
          after: 0,
          onError,
        });

        await vi.advanceTimersByTimeAsync(50);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledOnce();
        const reported = onError.mock.calls[0]?.[0];
        expect(reported).toBeInstanceOf(RelayError);
        expect(reported).not.toBeInstanceOf(RelayNetworkError);
        expect((reported as RelayError).statusCode).toBe(200);

        await vi.advanceTimersByTimeAsync(1050);
        stop();

        expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
          "http://localhost:3000/api/messages/0x1?after=0",
          "http://localhost:3000/api/messages/0x1?after=0",
        ]);
        expect(callback).toHaveBeenCalledWith([message("a", 4)]);
      } finally {
        vi.useRealTimers();
      }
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
