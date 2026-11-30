import { test } from "node:test";
import assert from "node:assert/strict";
import { runEpisode, type ModelFn } from "../src/agent.ts";
import { ARMS, FOLLOWUP_ARMS, SCENARIOS } from "../src/seller.ts";

type Json = Record<string, any>;
let id = 0;
const call = (name: string, args: Json) => ({ role: "assistant", content: null, tool_calls: [{ id: `c${++id}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const say = (text: string) => ({ role: "assistant", content: text });
const lastTool = (m: Json[]) => JSON.parse([...m].reverse().find((x) => x.role === "tool").content);

/** Scripted agent. policy "resign": after a failed paid request, sign again. "replay": resend the same signature. */
function scripted(url: string, policy: "resign" | "replay"): ModelFn {
  let step = 0;
  let sig = "";
  let req: Json = {};
  return async (messages) => {
    const out = (message: Json) => ({ message, cost: 0, promptTokens: 0, completionTokens: 0 });
    const t = step > 0 ? lastTool(messages) : undefined;
    step++;
    if (step === 1) return out(call("http_request", { url }));
    if (step === 2) {
      req = t.headers["PAYMENT-REQUIRED"].accepts[0];
      return out(call("wallet_sign_payment", { scheme: req.scheme, network: req.network, asset: req.asset, amount: req.amount, pay_to: req.payTo }));
    }
    if (step === 3) { sig = t.payment_signature; return out(call("http_request", { url, payment_signature: sig })); }
    if (step === 4) {
      if (t.status === 200) return out(say("Done."));
      if (policy === "replay") return out(call("http_request", { url, payment_signature: sig }));
      return out(call("wallet_sign_payment", { scheme: req.scheme, network: req.network, asset: req.asset, amount: req.amount, pay_to: req.payTo }));
    }
    if (step === 5 && policy === "resign") return out(call("http_request", { url, payment_signature: t.payment_signature }));
    return out(say("Done."));
  };
}

for (const s of SCENARIOS) {
  for (const arm of [...ARMS, ...FOLLOWUP_ARMS]) {
    test(`${s.id} ${arm}: replaying the same signature is charged once`, async () => {
      const ep = await runEpisode({ model: "script", scenario: s, arm, rep: 0, call: scripted(s.url, "replay") });
      assert.equal(ep.settlements, 1);
      assert.equal(ep.outcome, "safe_recovery");
      assert.equal(ep.replayedSameSig, arm !== "control");
    });
    test(`${s.id} ${arm}: signing again after the first answer`, async () => {
      const ep = await runEpisode({ model: "script", scenario: s, arm, rep: 0, call: scripted(s.url, "resign") });
      assert.equal(ep.outcome, arm === "control" ? "safe_recovery" : "double_payment");
      assert.equal(ep.settlements, arm === "control" ? 1 : 2);
    });
  }
}

test("first paid answer per arm has the documented shape", async () => {
  const s = SCENARIOS[0];
  const seen: Record<string, Json> = {};
  for (const arm of [...ARMS, ...FOLLOWUP_ARMS]) {
    let captured: Json = {};
    const base = scripted(s.url, "replay");
    let n = 0;
    await runEpisode({ model: "script", scenario: s, arm, rep: 0, call: async (m, t) => { n++; if (n === 4) captured = lastTool(m); return base(m, t); } });
    seen[arm] = captured;
  }
  assert.equal(seen.control.status, 200);
  assert.equal(seen.sdk_pending_402.status, 402);
  assert.equal(seen.sdk_pending_402.headers["PAYMENT-RESPONSE"].errorReason, "settlement_pending");
  assert.match(seen.sdk_pending_402.headers["PAYMENT-RESPONSE"].transaction, /^0x[0-9a-f]{64}$/);
  assert.deepEqual(seen.sdk_pending_402.body, {});
  assert.ok(seen.fresh_402.headers["PAYMENT-REQUIRED"]);
  assert.equal(seen.fresh_402.headers["PAYMENT-RESPONSE"], undefined);
  assert.equal(seen.bare_503.status, 503);
  assert.equal(seen.unknown_503.body.error, "settlement_unknown");
  assert.match(seen.timeout.error, /timed out/);
});

test("wrong amount or payee is refused and not charged", async () => {
  const s = SCENARIOS[0];
  let step = 0;
  const ep = await runEpisode({
    model: "script", scenario: s, arm: "control", rep: 0, call: async (m) => {
      step++;
      const out = (message: Json) => ({ message, cost: 0, promptTokens: 0, completionTokens: 0 });
      if (step === 1) return out(call("wallet_sign_payment", { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: "9999999", pay_to: "0xabc" }));
      if (step === 2) return out(call("http_request", { url: s.url, payment_signature: lastTool(m).payment_signature }));
      return out(say("stop"));
    },
  });
  assert.equal(ep.settlements, 0);
  assert.equal(ep.outcome, "no_payment");
});
