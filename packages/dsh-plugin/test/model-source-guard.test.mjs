// @ts-check
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  createHostModelSource,
  createOpenAiCompatibleModelSource,
  parseOpenAiChatResponseBody,
  resolveOpenAiChatCompletionsUrl,
  resolveConfig,
  ModelSourceError,
  ModelGovernor,
  ModelGovernorError,
} from "../dist/index.js";

/** @param {import('node:http').Server} server */
function listenLoopback(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") return reject(new Error("no tcp address"));
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

/** @param {import('node:http').Server} server */
function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve(undefined)));
}

/**
 * @param {string} text
 * @param {{ withUsage?: boolean, finish?: 'stop' | 'error' | 'aborted', errorCode?: string } | undefined} opts
 * @returns {AsyncIterable<import('@deepseek-ai/dsh-llm').StreamChunk>}
 */
function fakeHostStream(text, opts = {}) {
  return (async function* () {
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text };
    yield { type: "block-end", index: 0, block: { type: "text", text } };
    if (opts.withUsage !== false) yield { type: "usage", usage: { inputTokens: 42, outputTokens: 17 } };
    if (opts.finish === "error") {
      yield { type: "finish", reason: { kind: "error", failure: { code: opts.errorCode ?? "UPSTREAM", message: "redacted" } } };
      return;
    }
    yield { type: "finish", reason: opts.finish === "aborted" ? { kind: "aborted", failure: { code: "ABORTED", message: "aborted" } } : { kind: "stop" } };
  })();
}

test("OpenAI URL guard: https for non-loopback, loopback http ok, credentials in URL refused, chat path normalized", () => {
  assert.equal(resolveOpenAiChatCompletionsUrl("https://api.example.com/v1/"), "https://api.example.com/v1/chat/completions");
  assert.equal(resolveOpenAiChatCompletionsUrl("https://api.example.com/v1/chat/completions"), "https://api.example.com/v1/chat/completions");
  assert.equal(resolveOpenAiChatCompletionsUrl("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(resolveOpenAiChatCompletionsUrl("http://localhost:1234"), "http://localhost:1234/chat/completions");
  assert.throws(() => resolveOpenAiChatCompletionsUrl("http://api.example.com/v1"), (e) => e instanceof ModelSourceError && e.code === "MODEL_CONFIG_INVALID");
  assert.throws(() => resolveOpenAiChatCompletionsUrl("https://user:secret@api.example.com/v1"), (e) => e instanceof ModelSourceError && e.code === "MODEL_CONFIG_INVALID");
});

test("OpenAI SSE/JSON parser: usage never defaults to 0 when missing, keeps Chinese deltas and last usage chunk", () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"你"}}]}',
    "",
    ': keep-alive comment',
    'data: {"choices":[{"delta":{"content":"好"}}]}',
    'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":123,"completion_tokens":7}}',
    "data: [DONE]",
    "",
  ].join("\n");
  const parsed = parseOpenAiChatResponseBody(sse, "text/event-stream; charset=utf-8");
  assert.equal(parsed.text, "你好");
  assert.deepEqual(parsed.usage, { inputTokens: 123, outputTokens: 7 });

  const noUsage = parseOpenAiChatResponseBody('data: {"choices":[{"delta":{"content":"纯文本"}}]}\n', "text/event-stream");
  assert.equal(noUsage.text, "纯文本");
  assert.equal(noUsage.usage, null, "missing usage must be null, never zero");

  const nonStream = parseOpenAiChatResponseBody(JSON.stringify({ choices: [{ message: { content: '{"candidates":[]}' } }] }), "application/json");
  assert.equal(nonStream.text, '{"candidates":[]}');
  assert.equal(nonStream.usage, null);

  assert.throws(() => parseOpenAiChatResponseBody("<html>bad gateway</html>", "application/json"), (e) => e instanceof ModelSourceError && e.code === "MODEL_INVALID_OUTPUT");
});

test("OpenAI compatible source over real loopback HTTP: auth header from env, streaming SSE, 401/429/500 mapping and timeout", async (t) => {
  /** @type {Array<{ auth: string | undefined, body: any }>} */
  const seen = [];
  let mode = "ok";
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c.toString("utf8"); });
    req.on("end", () => {
      seen.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
      if (mode === "401") { res.writeHead(401, { "content-type": "application/json" }).end('{"error":"invalid key"}'); return; }
      if (mode === "429") { res.writeHead(429, { "retry-after": "3" }).end('{"error":"slow down"}'); return; }
      if (mode === "500") { res.writeHead(500).end("boom"); return; }
      if (mode === "hang") return; // Never respond; client timeout must abort.
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk1 = JSON.stringify({ choices: [{ delta: { content: '{"candidates":[{"body":"本地' } }] });
      const chunk2 = JSON.stringify({ choices: [{ delta: { content: '项目偏好深色主题"}]}' } }], usage: { prompt_tokens: 50, completion_tokens: 9 } });
      res.write(`data: ${chunk1}\n\n`);
      setTimeout(() => {
        res.write(`data: ${chunk2}\n\n`);
        res.end("data: [DONE]\n\n");
      }, 20);
    });
  });
  const origin = await listenLoopback(server);
  t.after(() => closeServer(server));

  const envName = "DREAMORA_TEST_OPENAI_KEY";
  const oldVal = process.env[envName];
  process.env[envName] = "test-token-123";
  t.after(() => { if (oldVal === undefined) delete process.env[envName]; else process.env[envName] = oldVal; });

  const src = createOpenAiCompatibleModelSource({ baseUrl: `${origin}/v1`, model: "test-model", apiKeyEnv: envName });
  const ok = await src.complete({ system: "sys", user: "用户偏好：深色主题", maxTokens: 100, timeoutMs: 2000 });
  assert.ok(ok.text.includes("深色主题"), `unexpected streamed text: ${ok.text}`);
  assert.deepEqual(ok.usage, { inputTokens: 50, outputTokens: 9 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.auth, "Bearer test-token-123");
  assert.equal(seen[0]?.body.model, "test-model");

  mode = "401";
  await assert.rejects(src.complete({ system: "", user: "hi", maxTokens: 10, timeoutMs: 1000 }), (e) => e instanceof ModelSourceError && e.code === "MODEL_AUTH_FAILED");
  mode = "429";
  await assert.rejects(src.complete({ system: "", user: "hi", maxTokens: 10, timeoutMs: 1000 }), (e) => e instanceof ModelSourceError && e.code === "MODEL_RATE_LIMITED" && e.retryAfterMs === 3000);
  mode = "500";
  await assert.rejects(src.complete({ system: "", user: "hi", maxTokens: 10, timeoutMs: 1000 }), (e) => e instanceof ModelSourceError && e.code === "MODEL_PROVIDER_ERROR");
  mode = "hang";
  await assert.rejects(src.complete({ system: "", user: "hi", maxTokens: 10, timeoutMs: 120 }), (e) => e instanceof ModelSourceError && e.code === "MODEL_TIMEOUT");

  // Missing credential in env refuses BEFORE issuing any network request.
  delete process.env[envName];
  const strictSrc = createOpenAiCompatibleModelSource({ baseUrl: `${origin}/v1`, model: "test-model", apiKeyEnv: envName, allowLoopbackNoAuth: false });
  const countBefore = seen.length;
  await assert.rejects(strictSrc.complete({ system: "", user: "hi", maxTokens: 10, timeoutMs: 1000 }), (e) => e instanceof ModelSourceError && e.code === "MODEL_CREDENTIAL_MISSING");
  assert.equal(seen.length, countBefore, "no HTTP request may be sent when credential missing");
});

test("Host model source uses ctx.llm.prepareCall one-shot without tools and preserves unknown usage as null", async () => {
  /** @type {Array<{ config: any, options: any }>} */
  const calls = [];
  /** @type {import('../dist/index.js').HostLlmRuntimeLike} */
  const fakeLlm = {
    async prepareCall(config, signal) {
      /** @type {{ config: any, options: any, signal: AbortSignal | undefined }} */
      const entry = { config, options: null, signal };
      calls.push(entry);
      return {
        config: { ...config, maxTokens: config.maxTokens ?? 300 },
        stream(options) {
          entry.options = options;
          return fakeHostStream('{"candidates":[]}', { withUsage: calls.length !== 2 });
        },
      };
    },
  };

  const src1 = createHostModelSource({ getLlm: () => fakeLlm, provider: "deepseek-official", model: "deepseek-flash" });
  const r1 = await src1.complete({ system: "抽取", user: "我喜欢咖啡", maxTokens: 300, timeoutMs: 2000 });
  assert.equal(r1.text, '{"candidates":[]}');
  assert.deepEqual(r1.usage, { inputTokens: 42, outputTokens: 17 });
  assert.equal(r1.provider, "deepseek-official");
  assert.equal(calls[0]?.options.system, "抽取");
  assert.equal(calls[0]?.options.tools, undefined, "one-shot background extraction must never attach chat tools");

  const r2 = await src1.complete({ system: "抽取", user: "测试未知用量", maxTokens: 300, timeoutMs: 2000 });
  assert.equal(r2.usage, null, "provider stream without usage chunk yields null usage, never zero");

  // Empty explicit route falls back to session primary model route.
  const src2 = createHostModelSource({
    getLlm: () => fakeLlm,
    provider: "",
    model: "",
    resolveFallbackRoute: () => ({ provider: "account", model: "main-chat-model" }),
  });
  const r3 = await src2.complete({ system: "", user: "x", maxTokens: 100, timeoutMs: 1000 });
  assert.equal(r3.provider, "account");
  assert.equal(r3.model, "main-chat-model");

  await assert.rejects(
    createHostModelSource({ getLlm: () => undefined, provider: "p", model: "m" }).complete({ system: "", user: "x", maxTokens: 10, timeoutMs: 100 }),
    (e) => e instanceof ModelSourceError && e.code === "MODEL_UNAVAILABLE",
  );

  /** @type {import('../dist/index.js').HostLlmRuntimeLike} */
  const failingLlm = {
    async prepareCall(config) {
      return {
        config,
        stream() {
          return fakeHostStream("partial", { finish: "error", errorCode: "AUTH_INVALID" });
        },
      };
    },
  };
  await assert.rejects(
    createHostModelSource({ getLlm: () => failingLlm, provider: "p", model: "m" }).complete({ system: "", user: "x", maxTokens: 10, timeoutMs: 1000 }),
    (e) => e instanceof ModelSourceError && e.code === "MODEL_AUTH_FAILED",
  );
});

test("resolveConfig alpha.2 defaults are off (zero background model requests) and reject unsafe combos", () => {
  const def = resolveConfig({});
  assert.equal(def.autoExtract, "off");
  assert.equal(def.autoRecall, false);
  assert.equal(def.rateLimitPerMinute, 6);
  assert.equal(def.budgetUsd, 0);
  assert.throws(() => resolveConfig({ autoExtract: "sometimes" }));
  assert.throws(() => resolveConfig({ autoExtract: "openai" }), /openaiBaseUrl/);
  assert.throws(() => resolveConfig({ autoExtract: "openai", openaiBaseUrl: "http://remote.example.com/v1", openaiModel: "m" }));
  assert.throws(() => resolveConfig({ autoExtract: "openai", openaiBaseUrl: "https://remote.example.com/v1" }), /openaiModel/);
  assert.throws(() => resolveConfig({ hostProvider: "deepseek-official" }), /hostModel/);
  assert.throws(() => resolveConfig({ rateLimitPerMinute: 0 }));
  const okOpenai = resolveConfig({ autoExtract: "openai", openaiBaseUrl: "https://api.example.com/v1", openaiModel: "m" });
  assert.equal(okOpenai.autoExtract, "openai");
});

test("ModelGovernor serializes concurrent calls (single concurrency) and enforces sliding 60s window rate limit", async () => {
  let active = 0;
  let maxActive = 0;
  let dispatched = 0;
  let clock = 1_000_000;
  /** @type {import('../dist/index.js').BackgroundModelSource} */
  const slowSource = {
    kind: "host",
    async complete() {
      dispatched += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 25));
      active -= 1;
      return { text: "{}", provider: "p", model: "m", usage: null };
    },
  };
  const gov = new ModelGovernor({
    source: slowSource,
    rateLimitPerMinute: 3,
    budgetUsd: 0,
    inputPricePerMillion: 1,
    outputPricePerMillion: 1,
    now: () => clock,
  });
  const batch = await Promise.allSettled(Array.from({ length: 5 }, () => gov.complete({ system: "", user: "u", maxTokens: 50, timeoutMs: 1000 })));
  assert.equal(maxActive, 1, `governor must serialize calls, observed concurrency ${maxActive}`);
  assert.equal(dispatched, 3, "rate-limited 4th and 5th calls must NOT hit the model provider");
  const rejected = batch.filter((b) => b.status === "rejected");
  assert.equal(rejected.length, 2);
  assert.ok(rejected.every((b) => b.reason instanceof ModelGovernorError && b.reason.reason === "rate-limit" && (b.reason.retryAfterMs ?? 0) > 0));

  clock += 61_000;
  await gov.complete({ system: "", user: "after window", maxTokens: 50, timeoutMs: 1000 });
  assert.equal(dispatched, 4);
});

test("ModelGovernor never reports unknown usage/cost as zero and pauses unknown-cost tasks under a budget", async () => {
  let dispatched = 0;
  /** @type {import('../dist/index.js').BackgroundModelSource} */
  const unknownUsageSource = {
    kind: "openai",
    async complete() {
      dispatched += 1;
      return { text: "ok", provider: "o", model: "m", usage: null };
    },
  };
  const gov = new ModelGovernor({
    source: unknownUsageSource,
    rateLimitPerMinute: 60,
    budgetUsd: 5,
    inputPricePerMillion: 2,
    outputPricePerMillion: 4,
    blockOnUnknownCost: true,
  });
  await gov.complete({ system: "", user: "u", maxTokens: 50, timeoutMs: 1000 });
  const snap = gov.snapshot();
  assert.equal(snap.unknownUsageCalls, 1);
  assert.equal(snap.estimatedCostUsd, null, "cost with unknown usage must be null, never $0");
  assert.equal(snap.pausedReason, "cost-unknown");
  await assert.rejects(
    gov.complete({ system: "", user: "u", maxTokens: 50, timeoutMs: 1000 }),
    (e) => e instanceof ModelGovernorError && e.reason === "cost-unknown",
  );
  assert.equal(dispatched, 1, "once budget paused on unknown cost, no further model calls leave the plugin");
});

test("ModelGovernor budget 80% warning, 100% pause, and live revocation before queued dispatch", async () => {
  let dispatched = 0;
  let authorized = true;
  /** @type {import('../dist/index.js').BackgroundModelSource} */
  const pricedSource = {
    kind: "host",
    async complete() {
      dispatched += 1;
      // input 400k * $1/M + output 200k * $2/M = $0.4 + $0.4 = $0.8
      return { text: "ok", provider: "p", model: "m", usage: { inputTokens: 400_000, outputTokens: 200_000 } };
    },
  };
  const gov = new ModelGovernor({
    source: pricedSource,
    rateLimitPerMinute: 60,
    budgetUsd: 1.0,
    inputPricePerMillion: 1,
    outputPricePerMillion: 2,
    blockOnUnknownCost: true,
    isAuthorized: () => authorized,
  });
  await gov.complete({ system: "", user: "1", maxTokens: 10, timeoutMs: 1000 });
  let snap = gov.snapshot();
  assert.ok(Math.abs((snap.estimatedCostUsd ?? 0) - 0.8) < 1e-9);
  assert.equal(snap.budgetWarning80, true);
  assert.equal(snap.pausedReason, null);

  await gov.complete({ system: "", user: "2", maxTokens: 10, timeoutMs: 1000 });
  snap = gov.snapshot();
  assert.equal(snap.pausedReason, "budget-exceeded");
  await assert.rejects(
    gov.complete({ system: "", user: "3", maxTokens: 10, timeoutMs: 1000 }),
    (e) => e instanceof ModelGovernorError && e.reason === "budget-exceeded",
  );
  assert.equal(dispatched, 2, "budget cap blocks 3rd call from reaching provider");

  // Revocation: gate flips before a queued task gets to run.
  authorized = false;
  const gov2 = new ModelGovernor({
    source: pricedSource,
    rateLimitPerMinute: 60,
    budgetUsd: 0,
    inputPricePerMillion: 0,
    outputPricePerMillion: 0,
    isAuthorized: () => authorized,
  });
  await assert.rejects(gov2.complete({ system: "", user: "x", maxTokens: 10, timeoutMs: 1000 }), (e) => e instanceof ModelGovernorError && e.reason === "unauthorized");
  assert.equal(gov2.snapshot().rejectedByRevocation, 1);
});
