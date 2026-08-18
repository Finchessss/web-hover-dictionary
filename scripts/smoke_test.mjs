import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import path from "node:path";


const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dictionaryDir = path.join(projectDir, "dictionary");
const encoder = new TextEncoder();

function normalizeWord(word) {
  return word
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .trim();
}

function fnv1aUtf8(value) {
  let hash = 0x811c9dc5;
  for (const byte of encoder.encode(value)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function bucketName(key) {
  return (fnv1aUtf8(key) & 0xff).toString(16).padStart(2, "0");
}

async function loadBucket(name) {
  const started = performance.now();
  const source = await readFile(path.join(dictionaryDir, `${name}.json`), "utf8");
  const data = JSON.parse(source);
  return { data, elapsed: performance.now() - started };
}

async function lookup(word) {
  const key = normalizeWord(word);
  const { data, elapsed } = await loadBucket(bucketName(key));
  return { entry: data[key], elapsed };
}

const metadata = JSON.parse(await readFile(path.join(dictionaryDir, "meta.json"), "utf8"));
const shardNames = (await readdir(dictionaryDir))
  .filter((name) => /^[0-9a-f]{2}\.json$/.test(name))
  .sort();

assert.equal(shardNames.length, 256, "expected 256 dictionary shards");
let recordCount = 0;
for (const shardName of shardNames) {
  const data = JSON.parse(await readFile(path.join(dictionaryDir, shardName), "utf8"));
  for (const key of Object.keys(data)) {
    assert.equal(`${bucketName(key)}.json`, shardName, `wrong shard for ${key}`);
  }
  recordCount += Object.keys(data).length;
}
assert.equal(recordCount, metadata.recordCount, "record count differs from metadata");

const samples = {};
const sampleEntries = {};
for (const word of ["run", "running", "hello", "perceive", "better", "read"]) {
  const result = await lookup(word);
  assert.ok(result.entry, `missing sample word: ${word}`);
  assert.ok(result.entry[2], `missing translation: ${word}`);
  sampleEntries[word] = result.entry;
  samples[word] = {
    coldShardReadAndParseMs: Number(result.elapsed.toFixed(3)),
    headword: result.entry[0],
    phonetic: result.entry[1],
    pos: result.entry[3],
  };
}
assert.match(samples.run.pos, /vi\./, "run should contain its derived intransitive-verb POS");
assert.match(samples.run.pos, /vt\./, "run should contain its derived transitive-verb POS");
assert.match(sampleEntries.run[2], /\n/, "run should contain normalized meaning line breaks");
assert.doesNotMatch(sampleEntries.run[2], /\\n/, "run should not contain literal \\n separators");

const runKey = normalizeWord("run");
const runBucket = (await loadBucket(bucketName(runKey))).data;
const iterations = 100_000;
const cachedStarted = performance.now();
for (let index = 0; index < iterations; index += 1) {
  assert.ok(runBucket[runKey]);
}
const cachedElapsed = performance.now() - cachedStarted;

console.log(
  JSON.stringify(
    {
      shards: shardNames.length,
      records: recordCount,
      samples,
      cachedObjectLookups: iterations,
      cachedTotalMs: Number(cachedElapsed.toFixed(3)),
      cachedAverageMs: Number((cachedElapsed / iterations).toFixed(6)),
    },
    null,
    2
  )
);
