import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nodeTimers } from "../testing/timers";
import type { PlatformAdapter } from "../types";
import {
	AI_PROVIDERS,
	DEFAULT_AI_TIMEOUT_SECONDS,
	DEFAULT_MODELS,
	DEFAULT_PROVIDER,
	assertModelMatchesProvider,
	createAnthropicProvider,
	createOpenAIProvider,
	resolveProviderName,
} from "./index";

/** Minimal adapter: these tests only exercise secrets and settings. */
function adapter(settings: Record<string, unknown> = {}): PlatformAdapter {
	return {
		getSecret: async () => "test-key",
		getSetting: <T>(key: string) => settings[key] as T,
		timers: nodeTimers,
	} as unknown as PlatformAdapter;
}

type Sent = Parameters<PlatformAdapter["request"]>[0];

/** Adapter whose `request` records what it was asked to send. */
function requestingAdapter(
	respond: (req: Sent) => Promise<{ status: number; text: string }>,
	settings: Record<string, unknown> = {}
) {
	const sent: Sent[] = [];
	const platform = {
		...adapter(settings),
		request: async (req: Sent) => {
			sent.push(req);
			return respond(req);
		},
	} as unknown as PlatformAdapter;
	return { platform, sent };
}

/** What `fetch` rejects with when its abort signal fires. */
function timeoutError(): Error {
	const err = new Error("The operation was aborted");
	err.name = "TimeoutError";
	return err;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("provider request timeouts", () => {
	it("reports the provider, model and configured timeout when the request times out", async () => {
		const { platform } = requestingAdapter(async () => {
			throw timeoutError();
		}, { "vaultore.aiTimeoutSeconds": 30 });

		await expect(
			createOpenAIProvider(platform).complete({ model: "gpt-5-mini", prompt: "hi" })
		).rejects.toThrow(/OpenAI request for model "gpt-5-mini" timed out after 30s/);
	});

	// The reported failure was a bare "Failed to fetch" after 15.5 minutes, which
	// says nothing about what to do next.
	it("adds context to a bare transport failure", async () => {
		const { platform } = requestingAdapter(async () => {
			throw new TypeError("Failed to fetch");
		});

		await expect(
			createOpenAIProvider(platform).complete({ model: "gpt-5-mini", prompt: "hi" })
		).rejects.toThrow(/OpenAI request for model "gpt-5-mini" failed after .*Failed to fetch.*API key/s);
	});

	it("falls back to the default timeout when the setting is absent or nonsense", async () => {
		for (const setting of [undefined, 0, -5, Number.NaN, "soon"]) {
			const { platform } = requestingAdapter(async () => {
				throw timeoutError();
			}, { "vaultore.aiTimeoutSeconds": setting });

			await expect(
				createOpenAIProvider(platform).complete({ model: "m", prompt: "hi" })
			).rejects.toThrow(new RegExp(`timed out after ${DEFAULT_AI_TIMEOUT_SECONDS}s`));
		}
	});
});

describe("response handling", () => {
	it("keeps the HTTP status when the response is not ok", async () => {
		const { platform } = requestingAdapter(async () => ({ status: 429, text: "rate limited" }));

		await expect(
			createOpenAIProvider(platform).complete({ model: "gpt-5-mini", prompt: "hi" })
		).rejects.toThrow(/OpenAI error: 429 rate limited/);
	});

	it("does not rewrite an HTTP error as a transport failure", async () => {
		const { platform } = requestingAdapter(async () => ({ status: 500, text: "" }));

		await expect(
			createOpenAIProvider(platform).complete({ model: "m", prompt: "hi" })
		).rejects.toThrow(/OpenAI error: 500 <empty body>/);
	});
});

// =============================================================================
// PLATFORM REQUEST (#78)
// =============================================================================

describe("requests through the platform adapter", () => {
	// Global fetch from Obsidian's renderer carries a browser Origin, which
	// Anthropic rejects; the plugin supplies requestUrl instead. Stubbed for
	// every test here so a regression cannot reach the real APIs.
	let fetchSpy: ReturnType<typeof vi.fn>;
	beforeEach(() => {
		fetchSpy = vi.fn(async () => {
			throw new Error("core must not call global fetch");
		});
		vi.stubGlobal("fetch", fetchSpy);
	});

	it("sends an OpenAI completion through adapter.request", async () => {
		const { platform, sent } = requestingAdapter(async () => ({
			status: 200,
			text: JSON.stringify({ choices: [{ message: { content: "via adapter" } }] }),
		}), { "vaultore.aiTimeoutSeconds": 30 });

		const result = await createOpenAIProvider(platform).complete({
			model: "gpt-5-mini",
			prompt: "hi",
		});

		expect(result.content).toBe("via adapter");
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(sent).toHaveLength(1);
		const [req] = sent as [Sent];
		expect(req.url).toBe("https://api.openai.com/v1/chat/completions");
		expect(req.method).toBe("POST");
		expect(req.headers).toMatchObject({
			"Content-Type": "application/json",
			Authorization: "Bearer test-key",
		});
		expect(JSON.parse(req.body as string)).toMatchObject({
			model: "gpt-5-mini",
			messages: [{ role: "user", content: "hi" }],
		});
		expect(req.timeoutMs).toBe(30_000);
	});

	it("sends an Anthropic message through adapter.request", async () => {
		const { platform, sent } = requestingAdapter(async () => ({
			status: 200,
			text: JSON.stringify({ content: [{ text: "claude says hi" }] }),
		}));

		const result = await createAnthropicProvider(platform).complete({
			model: "claude-haiku-5-5",
			prompt: "hi",
		});

		expect(result.content).toBe("claude says hi");
		expect(fetchSpy).not.toHaveBeenCalled();
		const [req] = sent as [Sent];
		expect(req.url).toBe("https://api.anthropic.com/v1/messages");
		expect(req.headers).toMatchObject({
			"x-api-key": "test-key",
			"anthropic-version": "2023-06-01",
		});
		expect(JSON.parse(req.body as string)).toMatchObject({ model: "claude-haiku-5-5" });
	});

	// An AI cell runs without a container because its request offers the model
	// no tools (#410). A key added here needs that decision made again.
	it("sends nothing beyond the model, the prompt and the limits", async () => {
		const { platform, sent } = requestingAdapter(async (req) => ({
			status: 200,
			text: req.url.includes("anthropic")
				? JSON.stringify({ content: [{ text: "ok" }] })
				: JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
		}));
		const limits = { prompt: "hi", temperature: 0.5, maxTokens: 10 };

		await createOpenAIProvider(platform).complete({ model: "gpt-4o", ...limits });
		await createOpenAIProvider(platform).complete({ model: "gpt-5-mini", ...limits });
		await createAnthropicProvider(platform).complete({ model: "claude-haiku-5-5", ...limits });

		const messages = [{ role: "user", content: "hi" }];
		expect(sent.map((req) => JSON.parse(req.body as string))).toEqual([
			{ model: "gpt-4o", messages, temperature: 0.5, max_tokens: 10 },
			{ model: "gpt-5-mini", messages, max_completion_tokens: 10 },
			{ model: "claude-haiku-5-5", messages, temperature: 0.5, max_tokens: 10 },
		]);
	});

	it("keeps the status and body of an HTTP error the adapter returns", async () => {
		const { platform } = requestingAdapter(async () => ({
			status: 401,
			text: '{"error":"invalid x-api-key"}',
		}));

		await expect(
			createAnthropicProvider(platform).complete({ model: "claude-haiku-5-5", prompt: "hi" })
		).rejects.toThrow(/Anthropic error: 401 \{"error":"invalid x-api-key"\}/);
	});

	it("describes a transport failure from the adapter with provider, model and elapsed time", async () => {
		const { platform } = requestingAdapter(async () => {
			throw new Error("net::ERR_INTERNET_DISCONNECTED");
		});

		await expect(
			createOpenAIProvider(platform).complete({ model: "gpt-5-mini", prompt: "hi" })
		).rejects.toThrow(
			/OpenAI request for model "gpt-5-mini" failed after \d+(\.\d)?s: net::ERR_INTERNET_DISCONNECTED/
		);
	});

	it("reports a transport failure that is not an Error by its message", async () => {
		const { platform } = requestingAdapter(async () => {
			throw { status: 0, message: "socket hang up" };
		});

		await expect(
			createOpenAIProvider(platform).complete({ model: "gpt-5-mini", prompt: "hi" })
		).rejects.toThrow(/failed after \d+(\.\d)?s: socket hang up\./);
	});

	// requestUrl cannot be aborted, so the bound has to come from core.
	it("times out an adapter request that never settles", async () => {
		const { platform } = requestingAdapter(
			() => new Promise(() => undefined),
			{ "vaultore.aiTimeoutSeconds": 0.05 }
		);

		await expect(
			createOpenAIProvider(platform).complete({ model: "gpt-5-mini", prompt: "hi" })
		).rejects.toThrow(/OpenAI request for model "gpt-5-mini" timed out after 0.05s/);
	});
});

// =============================================================================
// MODEL ↔ PROVIDER (#78)
// =============================================================================

describe("model and provider resolution", () => {
	it("defines exactly one default model per provider", () => {
		expect(Object.keys(DEFAULT_MODELS).sort()).toEqual([...AI_PROVIDERS].sort());
		expect(DEFAULT_MODELS.openai).toBe("gpt-5-mini");
		expect(DEFAULT_MODELS.anthropic).toMatch(/^claude-/);
		expect(AI_PROVIDERS).toContain(DEFAULT_PROVIDER);
	});

	it("each default model passes its own provider's check", () => {
		for (const provider of AI_PROVIDERS) {
			expect(() => assertModelMatchesProvider(provider, DEFAULT_MODELS[provider])).not.toThrow();
		}
	});

	it.each([
		["openai", "claude-sonnet-4-20250514"],
		["openai", "Claude-Haiku-4-5"],
		["anthropic", "gpt-5-mini"],
		["anthropic", "o1-preview"],
		["anthropic", "o3-mini"],
		["anthropic", "o4-mini"],
	] as const)("rejects %s with model %s, naming both and the fix", (provider, model) => {
		const other = provider === "openai" ? "Anthropic" : "OpenAI";
		const own = provider === "openai" ? "OpenAI" : "Anthropic";
		expect(() => assertModelMatchesProvider(provider, model)).toThrow(
			new RegExp(
				`Model "${model}" is an ${other} model, but the configured provider is ${own}.*defaultProvider`,
				"s"
			)
		);
	});

	it.each([
		["openai", "gpt-5-mini"],
		["openai", "o3-mini"],
		["anthropic", "claude-haiku-5-5"],
		// Ids that belong to neither are the provider's to judge, not ours.
		["openai", "my-fine-tune"],
		["anthropic", "my-proxy-model"],
	] as const)("accepts %s with model %s", (provider, model) => {
		expect(() => assertModelMatchesProvider(provider, model)).not.toThrow();
	});

	it("resolves an unknown provider name to an error, not to OpenAI", () => {
		expect(() => resolveProviderName("gemini")).toThrow(
			/Unknown AI provider "gemini".*openai, anthropic/
		);
		expect(resolveProviderName(undefined)).toBe(DEFAULT_PROVIDER);
		expect(resolveProviderName("anthropic")).toBe("anthropic");
	});
});
