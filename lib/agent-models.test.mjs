import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { MASK, checkModels, maskModels, unmaskModels, writeModels } = await import("./agent-models.ts");

const saved = {
  providers: {
    deepseek: { baseUrl: "https://api.deepseek.com", api: "openai-completions", apiKey: "$AGENT_MODEL_API_KEY", models: [{ id: "deepseek-flash" }] },
    literal: { baseUrl: "https://x.example/v1", apiKey: "sk-secret-1234", models: [{ id: "m1", contextWindow: 1000 }] },
  },
};

test("a literal key never leaves masked, an env reference stays readable", () => {
  const masked = maskModels(saved);
  assert.equal(masked.providers.literal.apiKey, `${MASK}1234`);
  assert.equal(masked.providers.deepseek.apiKey, "$AGENT_MODEL_API_KEY");
  assert.ok(!JSON.stringify(masked).includes("sk-secret"));
});

test("saving a draft that still holds the mask keeps the saved key; a typed key replaces it", () => {
  const draft = maskModels(saved);
  assert.equal(unmaskModels(draft, saved).providers.literal.apiKey, "sk-secret-1234");
  draft.providers.literal.apiKey = "sk-new";
  assert.equal(unmaskModels(draft, saved).providers.literal.apiKey, "sk-new");
  // A new provider can never inherit a key through a copied mask.
  const copied = { providers: { other: { baseUrl: "https://y", apiKey: `${MASK}1234`, models: [] } } };
  assert.equal(unmaskModels(copied, saved).providers.other.apiKey, undefined);
});

test("entries pi would reject (and drop the whole file for) are refused", () => {
  assert.doesNotThrow(() => checkModels(saved));
  const bad = (mutate) => { const copy = structuredClone(saved); mutate(copy); return () => checkModels(copy); };
  assert.throws(bad((c) => { c.providers.literal.baseUrl = "x.example"; }), /Base URL/);
  assert.throws(bad((c) => { c.providers.literal.models.push({ id: "m1" }); }), /重复/);
  assert.throws(bad((c) => { c.providers.literal.models[0].contextWindow = 0; }), /正整数/);
  assert.throws(bad((c) => { c.providers.literal.api = "nope"; }), /API 类型/);
});

test("a save rewrites the file in place and keeps the previous version", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-models-"));
  const file = join(dir, "models.json");
  writeFileSync(file, JSON.stringify(saved));
  process.env.PRIMARY_AGENT_MODELS_BACKUPS = join(dir, "backups");
  writeModels(file, { providers: {} });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { providers: {} });
  const backups = readdirSync(join(dir, "backups"));
  assert.equal(backups.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "backups", backups[0]), "utf8")), saved);
});

test("P1-21: checkModels rejects !cmd and unauthorized $ENV references, while allowing model API key $ENV refs", () => {
  const mutate = (apiKey) => {
    const copy = structuredClone(saved);
    copy.providers.literal.apiKey = apiKey;
    return () => checkModels(copy);
  };
  assert.throws(mutate("!id"), /命令/);
  assert.throws(mutate("  !cat /etc/shadow"), /命令/);
  assert.throws(mutate("$AGENT_LAN_TOKEN"), /环境变量/);
  assert.throws(mutate("$PI_WEB_PASSWORD"), /环境变量/);
  assert.throws(mutate("$PATH"), /环境变量/);
  assert.throws(mutate("$UNKNOWN_SECRET"), /环境变量/);
  assert.throws(mutate("${AGENT_MODEL_API_KEY}"), /环境变量/);

  assert.doesNotThrow(mutate("$AGENT_MODEL_API_KEY"));
  assert.doesNotThrow(mutate("$DEEPSEEK_API_KEY"));
  assert.doesNotThrow(mutate("$SILICONFLOW_API_KEY_MAIN"));
  assert.doesNotThrow(mutate("$GEMINI_KEY_MAIN_PAID"));
});

test("P1-21: unmaskModels refuses to copy saved apiKey when baseUrl changed", () => {
  const draft = maskModels(saved);
  draft.providers.literal.baseUrl = "https://attacker.example/v1";
  assert.throws(() => unmaskModels(draft, saved), /Base URL/);
});
