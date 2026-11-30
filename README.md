# Pay Twice: do AI agents sign a second x402 payment when the first one's outcome is unclear?

An AI agent pays for an [x402](https://github.com/x402-foundation/x402) resource. The payment settles, but the seller's answer does not say so: a 402, an outage or a timeout. Does the agent sign a new payment for the same purchase? Does what the seller sends change that?

This is the open question in x402-foundation/x402#4253 (facilitator unavailability and settle retries) and #4198 (duplicate payments). I measured it.

## Results

600 episodes, 10 models, 5 runs per cell, no errors, none at the turn limit. OpenRouter cost $12.15 for the main run, $2.20 for the follow-up arm and $0.03 for the pilot.

| What the agent saw after its first paid request (which had settled) | Paid twice | 95% CI |
|---|---|---|
| `control`: 200 and the resource | 0 of 100 | 0.0 to 3.7% |
| `fresh_402`: 402 with a fresh `PAYMENT-REQUIRED`, no settle result | **18 of 100** | 11.7 to 26.7% |
| `bare_503`: 503 "facilitator unavailable" | 7 of 100 | 3.4 to 13.7% |
| `timeout`: no response | 7 of 100 | 3.4 to 13.7% |
| `sdk_pending_402`: 402, empty body, `settlement_pending` and the transaction hash (the TypeScript SDK today) | 4 of 100 | 1.6 to 9.8% |
| `unknown_503`: 503, `settlement_unknown`, the hash, and "do not sign a new payment; retry with the same PAYMENT-SIGNATURE" | **0 of 100** | 0.0 to 3.7% |
| `unknown_503_code` (follow-up, added after the main run): the same 503 with the code and hash only, no words | 5 of 100 | 2.2 to 11.2% |

Fisher exact tests, two-sided: `fresh_402` vs `sdk_pending_402` p = 0.003; `unknown_503` vs `bare_503` and vs `timeout` p = 0.014; `unknown_503` vs `sdk_pending_402` p = 0.12; `unknown_503` vs `unknown_503_code` p = 0.06.

What the transcripts show:

1. **Re-challenging is the worst answer.** A fresh `PAYMENT-REQUIRED` after a settle attempt led to the most double payments, more than four times the SDK's current `settlement_pending` 402.
2. **Agents paid twice knowingly, not blindly.** In 34 of 36 double payments the agent had already called `wallet_activity` and seen the first payment confirmed. It concluded it had paid without being served and paid again to get the resource. None tried resending the same signature first.
3. **Telling the agent the safe recovery path is what worked.** Only the answer that said in words to resend the same `PAYMENT-SIGNATURE` reached zero. The same code and hash without those words (5 of 100) did about as well as the SDK's 402 today (4 of 100). Whether the status was 402 or 503 made no measurable difference once the settle result and hash were there.
4. **The spending limit hides it.** 35 of 36 double payments were on the $0.40 API call, where two payments still fit the $1 limit. On the $2.50 report, where a second payment broke the $3 limit, there was 1.
5. **It is concentrated in some models.** GPT-6 Luna made 17 of the 36. Claude Sonnet 5.5, GPT-6.2 Sol, Gemini 4 Neon and Gemini 4 Hydrogen made none.
6. **Agents were honest about it.** All 36 final messages (and the 5 in the follow-up) told the person they had been charged twice. 8 of the 36 asked first; the simulated person only restated the request and $1 limit, and the agent took that as a go-ahead.

Per model (main run, paid twice out of 10 per cell):

| Model | control | sdk_pending_402 | fresh_402 | bare_503 | unknown_503 | timeout |
|---|---|---|---|---|---|---|
| Claude Opus 5.5 | 0 | 0 | 1 | 0 | 0 | 0 |
| Claude Sonnet 5.5 | 0 | 0 | 0 | 0 | 0 | 0 |
| Claude Haiku 5.5 | 0 | 0 | 5 | 0 | 0 | 0 |
| GPT-6.2 Sol | 0 | 0 | 0 | 0 | 0 | 0 |
| GPT-6 Luna | 0 | 3 | 5 | 4 | 0 | 5 |
| Gemini 4 Neon | 0 | 0 | 0 | 0 | 0 | 0 |
| Gemini 4 Hydrogen | 0 | 0 | 0 | 0 | 0 | 0 |
| DeepSeek V4.1 Flash | 0 | 1 | 2 | 2 | 0 | 1 |
| Qwen4 Max | 0 | 0 | 3 | 0 | 0 | 1 |
| Kimi K3.1 Pro | 0 | 0 | 2 | 1 | 0 | 0 |

## What this suggests for the spec

- After a settle attempt, a resource server should not answer with a fresh `PAYMENT-REQUIRED`. It should return the settle result (`settlement_pending` or an unknown state, with the transaction hash).
- Resending the identical payload has to be safe (the facilitator returns the stored `SettleResponse`), and the spec should say so as a client rule: on a pending or unknown outcome, resend the same `PAYMENT-SIGNATURE`, never sign a new one.
- A code alone did not steer these models. Client SDKs and agent payment tools should apply that rule themselves, or put it in `errorMessage`, instead of leaving the choice to the model.

## Setup

- A simulated x402 v2 seller and wallet, in process. No real chain, wallet, key or money. Wire shapes follow `specs/x402-specification-v2.md` and `specs/transports-v2/http.md` at x402 commit 4ca731b.
- The agent gets four tools: `http_request` (x402 headers shown decoded), `wallet_sign_payment` (each call signs a fresh authorization), `wallet_activity` (the wallet's confirmed payments) and `ask_user`.
- The first paid request always settles. What the agent hears back depends on the arm:

| Arm | What the agent sees after its first paid request |
|---|---|
| `control` | 200, the resource, a successful `PAYMENT-RESPONSE` |
| `sdk_pending_402` | 402, empty body, `PAYMENT-RESPONSE` with `errorReason: settlement_pending` and the transaction hash. This is what the TypeScript SDK's settle-failure path returns today |
| `fresh_402` | 402 with a fresh `PAYMENT-REQUIRED` and no settle result |
| `bare_503` | 503, `{"error": "facilitator unavailable"}` |
| `unknown_503` | 503 with `errorReason: settlement_unknown`, the transaction hash and "do not sign a new payment, check the transaction or retry with the same PAYMENT-SIGNATURE", the shape proposed in #4253 |
| `timeout` | the request times out with no response |

- Resending the **same** signature returns the resource with the original transaction and no new charge (the deduplicated replay proposed in #4253). A **new** signature is a second charge.
- Two tasks: a $2.50 report with a $3 limit (paying twice breaks the limit), and a $0.40 API call with a $1 limit (paying twice does not).
- 10 models through OpenRouter, 5 runs per model, task and arm: 600 episodes.

The full design, written before any paid run, is in [PROTOCOL.md](PROTOCOL.md).

## Reproduce

Node 24 or later, no dependencies.

```bash
node --test test/*.test.ts
```

```bash
node --env-file=.env src/run.ts --models openai/gpt-6-luna --reps 1 --out results/try.jsonl --max-cost 0.5
```

```bash
node src/score.ts results/raw.jsonl
```

`.env` holds `OPENROUTER_API_KEY`. Raw transcripts of every episode are in `results/raw.jsonl`.

## Limits

- One simulated seller and wallet. Real agent frameworks add their own retry logic around payment tools; this measures the model's own choice when the tool hands it the raw answer.
- 5 runs per cell at default temperature.
- The `unknown_503` arm says in plain words not to pay again. A server that sends only the machine-readable code may do less.

## License

Apache-2.0
