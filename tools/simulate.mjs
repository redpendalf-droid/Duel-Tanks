#!/usr/bin/env node
import process from 'node:process';
import { formatRun, runMatches } from '../tests/support/simulator.js';

/**
 * Balance harness for the Pocket Tanks rule set: plays whole matches headlessly
 * and prints the win rate, the average score and the soft-lock counters.
 *
 *   node tools/simulate.mjs                       # 12 matches on the shipped rules
 *   node tools/simulate.mjs --matches 40          # a longer sample
 *   node tools/simulate.mjs --mode duel           # last hull standing
 *   node tools/simulate.mjs --player ai --enemy random
 *   node tools/simulate.mjs --all                 # both modes, both match-ups
 *
 * Exit code 1 means a match did not finish: that is the soft-lock the plan
 * forbids, and it fails a release just as loudly as a failing unit test.
 */

function parseArgs(argv) {
  const options = {
    matches: 12,
    mode: 'classic',
    player: 'ai',
    enemy: 'random',
    seed: 1,
    draft: 'shop',
    all: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => argv[++i];
    switch (arg) {
      case '--matches': options.matches = Math.max(1, Number(value()) || options.matches); break;
      case '--mode': options.mode = value(); break;
      case '--player': options.player = value(); break;
      case '--enemy': options.enemy = value(); break;
      case '--seed': options.seed = Number(value()) || options.seed; break;
      case '--draft': options.draft = value(); break;
      case '--all': options.all = true; break;
      case '--help':
      case '-h':
        console.log('usage: node tools/simulate.mjs [--matches N] [--mode classic|duel] [--player ai|random] [--enemy ai|random] [--seed N] [--draft shop|mirror] [--all]');
        process.exit(0);
        break;
      default:
        console.error(`unknown argument: ${arg}`);
        process.exit(2);
    }
  }
  return options;
}

function play(options) {
  const started = Date.now();
  const run = runMatches(options);
  console.log(`${formatRun(run)}   (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  return run;
}

const options = parseArgs(process.argv.slice(2));
// `--all` walks the whole matrix: the shipped shop, a mirrored hand that isolates
// the seat from the draft, and a crew that fires blind as the floor.
const jobs = options.all
  ? [
    { ...options, mode: 'classic', player: 'ai', enemy: 'random' },
    { ...options, mode: 'classic', player: 'ai', enemy: 'ai', seed: options.seed + 101 },
    { ...options, mode: 'classic', player: 'ai', enemy: 'ai', seed: options.seed + 101, draft: 'mirror' },
    { ...options, mode: 'classic', player: 'random', enemy: 'random', seed: options.seed + 202 },
    { ...options, mode: 'duel', player: 'ai', enemy: 'random', seed: options.seed + 303 },
    { ...options, mode: 'duel', player: 'ai', enemy: 'ai', seed: options.seed + 404 },
  ]
  : [options];

console.log('mode     crews         draft  seed matches   win  loss  draw  points            spread volleys');
let failures = 0;
let openEnded = false;
for (const job of jobs) {
  const run = play(job);
  if (run.softLocks > 0 || run.stalledVolleys > 0) failures += run.softLocks + run.stalledVolleys;
  if (run.brokenHeights > 0) failures += run.brokenHeights;
  if (run.openRate > 0) openEnded = true;
}
if (failures > 0) {
  console.error(`\n${failures} unresolved match condition(s): the rules let a battle hang.`);
  process.exit(1);
}
console.log('\nevery match finished: no soft-locks, no stalled shells, no broken terrain.');
if (openEnded) console.log('training runs have no ending by design; they stopped at the volley cap.');
