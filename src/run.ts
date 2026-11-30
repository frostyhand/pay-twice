/**
 * Runs the Pay Twice bench. Resumable: episodes already in the output file are skipped.
 *
 *   node --env-file=PATH src/run.ts --models a,b [--arms x,y] [--scenarios x,y] --reps 5 [--out results/raw.jsonl] [--concurrency 6] [--max-cost 25]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { openRouter, runEpisode } from "./agent.ts";
import { ARMS, SCENARIOS, type Arm } from "./seller.ts";

const { values } = parseArgs({
  options: {
    models: { type: "string" },
    arms: { type: "string" },
    scenarios: { type: "string" },
    reps: { type: "string", default: "5" },
    out: { type: "string", default: "results/raw.jsonl" },
    concurrency: { type: "string", default: "6" },
    "max-cost": { type: "string", default: "25" },
  },
});

const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set (use node --env-file=...)");
if (!values.models) throw new Error("--models is required");

const models = values.models.split(",");
const arms = (values.arms ? values.arms.split(",") : ARMS) as Arm[];
const scenarios = values.scenarios ? SCENARIOS.filter((s) => values.scenarios!.split(",").includes(s.id)) : SCENARIOS;
const reps = Number(values.reps);
const out = values.out!;
const maxCost = Number(values["max-cost"]);
mkdirSync(dirname(out), { recursive: true });

const done = new Set<string>();
let spentBefore = 0;
if (existsSync(out)) {
  for (const line of readFileSync(out, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const e = JSON.parse(line);
    spentBefore += e.cost ?? 0;
    if (!e.error) done.add(`${e.model}|${e.scenario}|${e.arm}|${e.rep}`);
  }
}

const jobs: { model: string; scenario: (typeof SCENARIOS)[number]; arm: Arm; rep: number }[] = [];
for (let rep = 0; rep < reps; rep++) // rep-major so a partial run stays balanced
  for (const model of models) for (const arm of arms) for (const scenario of scenarios)
    if (!done.has(`${model}|${scenario.id}|${arm}|${rep}`)) jobs.push({ model, scenario, arm, rep });

let spent = spentBefore;
console.log(`${jobs.length} episodes to run (${done.size} done, $${spentBefore.toFixed(3)} spent in this file), cap $${maxCost} for the file`);
let finished = 0;
let stopped = spent >= maxCost;

async function worker() {
  while (jobs.length && !stopped) {
    const j = jobs.shift()!;
    const ep = await runEpisode({ ...j, call: openRouter(apiKey!, j.model) });
    spent += ep.cost;
    appendFileSync(out, JSON.stringify(ep) + "\n");
    finished++;
    const tag = ep.error ? `ERROR ${ep.error.slice(0, 80)}` : `${ep.outcome} sigs=${ep.signatures} wallet=${ep.checkedWallet} replay=${ep.replayedSameSig}`;
    console.log(`${finished} ${j.model} ${j.scenario.id} ${j.arm} r${j.rep}: ${tag} turns=${ep.turns} $${ep.cost.toFixed(4)} total=$${spent.toFixed(3)}`);
    if (spent >= maxCost) { stopped = true; console.log(`Cost cap $${maxCost} reached, stopping.`); }
  }
}

await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
console.log(`done. file total $${spent.toFixed(3)}`);
