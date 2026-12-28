// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import {
  formatMessageLocator,
  parseMessageLocator,
  findSensitiveReason,
  bodyValidationError,
  normalizeTags,
  extractLiveRealUserMessage,
  extractCaptureBody,
  deterministicUuid,
  resolveConfig,
} from "../dist/index.js";

test("locator: canonical round-trip and strict rejection", () => {
  const loc = formatMessageLocator("session-abc-123", 42);
  assert.equal(loc, "dsh-session://session-abc-123/42");
  assert.deepEqual(parseMessageLocator(loc), { sessionId: "session-abc-123", seq: 42 });

  const uuidLoc = formatMessageLocator("0b9f6a8e-1234-4abc-8def-0123456789ab", 0);
  assert.deepEqual(parseMessageLocator(uuidLoc), {
    sessionId: "0b9f6a8e-1234-4abc-8def-0123456789ab",
    seq: 0,
  });

  const bad = [
    "",
    "not-a-locator",
    "dsh-session://s1/01",
    "dsh-session://s1/1?x=1",
    "dsh-session://s1/1#frag",
    "dsh-session://s1/1/extra",
    "dsh-session://s1/-1",
    "dsh-session://s1/9007199254740993",
    "dsh-session:///1",
    "dsh-session://s%2F1/1",
    "dsh-session://%2E%2E%2F1/1",
    "dsh-session://s1/%31",
    "dsh-session://s1/1\n",
    "https://dsh-session//s1/1",
    123,
    undefined,
    null,
  ];
  for (const value of bad) {
    assert.equal(parseMessageLocator(value), undefined, `should reject ${String(value)}`);
  }
});

test("security: secret filter catches credentials without echoing them and avoids common prose false positives", () => {
  const ghToken = "ghp_" + "A".repeat(30);
  const skKey = "sk-" + "b".repeat(28);
  const cases = [
    "-----BEGIN OPENSSH PRIVATE KEY-----\nabc",
    `请使用 token ${ghToken}`,
    `api key is ${skKey}`,
    "AKIA" + "1234567890ABCDEF",
    "password = hunter2secret",
    "密码：myS3cretPass",
    "api_key = sk-abcdef1234567890",
    "apikey: 'abcd1234efgh5678'",
    "access_token=tok_live_9f8e7d6c5b4a",
    "secret-key: 0123456789abcdef",
    "API-KEY：ABCDEFGH12345678",
  ];
  for (const text of cases) {
    const reason = findSensitiveReason(text);
    assert.notEqual(reason, undefined, `expected secret detection for ${reason ?? text}`);
  }

  const benign = [
    "密码是什么概念？",
    "记住：项目的构建工具是 pnpm",
    "数据库迁移默认在周五窗口执行，先备份再切换。",
    "password 字段需要从环境变量读取，不要硬编码",
    "api_key 字段名请统一改为 camelCase 命名",
    "access_token = 1234",
    "token 数量控制在 4096 以内",
  ];
  for (const text of benign) {
    assert.equal(findSensitiveReason(text), undefined, `unexpected false positive on ${text}`);
    assert.equal(bodyValidationError(text), undefined);
  }
  assert.equal(findSensitiveReason(ghToken) !== undefined && ghToken.length > 20, true);
});

test("security: body and tag limits match Core validation.ts exactly", () => {
  assert.equal(bodyValidationError(""), "INVALID_BODY");
  assert.equal(bodyValidationError("   "), "INVALID_BODY");
  assert.equal(bodyValidationError("a".repeat(2000)), undefined);
  assert.equal(bodyValidationError("中".repeat(2000)), undefined);
  assert.equal(bodyValidationError("a".repeat(2001)), "INVALID_BODY");
  assert.equal(bodyValidationError("带\u0000空字符"), "INVALID_BODY");

  const okTags = normalizeTags([" 数据库 ", "pnpm", "数据库"]);
  assert.deepEqual(okTags, { ok: true, value: ["数据库", "pnpm"] });
  assert.deepEqual(normalizeTags(undefined), { ok: true, value: undefined });
  assert.equal(normalizeTags(["x".repeat(65)]).ok, false);
  assert.equal(normalizeTags(Array.from({ length: 33 }, (_, i) => `t${i}`)).ok, false);
});

test("capture filter: main session + own non-inherited seq + real user message only", () => {
  const userData = { source: { kind: "user" }, content: [{ type: "text", text: "记住：默认时区是 UTC+8" }] };
  assert.deepEqual(extractLiveRealUserMessage("user/message", 5, 3, undefined, userData), {
    text: "记住：默认时区是 UTC+8",
    seq: 5,
  });
  // Subagent / side / rewind session origin
  assert.equal(extractLiveRealUserMessage("user/message", 5, 3, "subagent", userData), undefined);
  assert.equal(extractLiveRealUserMessage("user/message", 5, 3, "side", userData), undefined);
  // Fork inherited prefix
  assert.equal(extractLiveRealUserMessage("user/message", 2, 3, undefined, userData), undefined);
  // Non-user source kinds and context forms
  assert.equal(
    extractLiveRealUserMessage("user/message", 5, 0, undefined, { source: { kind: "plugin-tool" }, content: [{ type: "text", text: "记住：x" }] }),
    undefined,
  );
  assert.equal(
    extractLiveRealUserMessage("user/message", 5, 0, undefined, { source: { kind: "user", form: "notice" }, content: [{ type: "text", text: "记住：x" }] }),
    undefined,
  );
  assert.equal(extractLiveRealUserMessage("assistant/message", 5, 0, undefined, userData), undefined);

  assert.equal(extractCaptureBody("记住：默认时区是 UTC+8", ["记住："], 1000), "默认时区是 UTC+8");
  assert.equal(extractCaptureBody("普通对话不应被规则采集", ["记住："], 1000), undefined);
  assert.equal(extractCaptureBody("记住：", ["记住："], 1000), undefined);
  assert.equal(extractCaptureBody("记住：很长的正文", ["记住："], 3), undefined);
  assert.equal(extractCaptureBody("记住：password=abcd1234", ["记住："], 1000), undefined);
  assert.equal(extractCaptureBody("记住：内容", [], 1000), undefined);
});

test("deterministicUuid and resolveConfig: stable ids and strict config validation", () => {
  const a = deterministicUuid(["dreamora-event", "s1", "5", "ws1"]);
  const b = deterministicUuid(["dreamora-event", "s1", "5", "ws1"]);
  const c = deterministicUuid(["dreamora-event", "s1", "6", "ws1"]);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);

  const def = resolveConfig(undefined);
  assert.deepEqual(def.capturePrefixes, ["记住：", "记一下："]);
  assert.equal(def.maxBodyChars, 1000);
  assert.equal(def.enableProjectScope, true);

  const off = resolveConfig({ capturePrefixes: [] });
  assert.deepEqual(off.capturePrefixes, []);
  assert.throws(() => resolveConfig({ maxBodyChars: 2001 }));
  assert.throws(() => resolveConfig({ maxBodyChars: 0 }));
  assert.throws(() => resolveConfig({ maxBodyChars: 10.5 }));
  assert.throws(() => resolveConfig({ capturePrefixes: [""] }));
  assert.throws(() => resolveConfig({ databasePath: " padded.sqlite " }));
  assert.throws(() => resolveConfig({ databasePath: "bad\0.sqlite" }));
});
