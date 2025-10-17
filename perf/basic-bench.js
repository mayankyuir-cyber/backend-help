// Basic KB performance tester — dependency-free
import { performance } from "node:perf_hooks";
import http from "node:http";
import https from "node:https";

const BASE = process.env.API_URL || "http://localhost:8787";
const ENDPOINTS = [
  "/api/kb/articles?limit=20&page=1",
  "/api/kb/articles/search?query=test&limit=10",
  "/api/kb/articles/popular",
];

const CONCURRENCY = 10;  // concurrent requests
const ITERATIONS = 50;   // total requests

async function fetchOnce(url) {
  return new Promise((resolve) => {
    const start = performance.now();
    const client = url.startsWith("https") ? https : http;
    const req = client.get(url, (res) => {
      res.on("error", () => resolve(Infinity));
      res.on("data", () => {}); // consume
      res.on("end", () => resolve(performance.now() - start));
    });
    req.on("error", () => resolve(Infinity));
    req.end();
  });
}

async function run() {
  console.log(`🚀 Benchmarking ${BASE} (${ITERATIONS} requests total)`);
  const times = [];
  const running = [];

  for (let i = 0; i < ITERATIONS; i++) {
    const url = BASE + ENDPOINTS[i % ENDPOINTS.length];
    const p = fetchOnce(url).then((t) => times.push(t));
    running.push(p);
    if (running.length >= CONCURRENCY) {
      await Promise.all(running.splice(0, running.length));
    }
  }
  await Promise.all(running);

  if (times.length === 0) {
    console.error("❌ No successful responses — check that backend is running at:", BASE);
    process.exit(1);
  }

  times.sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const p95 = times[Math.floor(times.length * 0.95)];
  const min = times[0];
  const max = times[times.length - 1];

  console.log(`✅ Requests: ${times.length}`);
  console.log(`⏱️  Avg: ${avg.toFixed(1)} ms`);
  console.log(`📈  p95: ${p95.toFixed(1)} ms`);
  console.log(`📉  Min: ${min.toFixed(1)} ms`);
  console.log(`📊  Max: ${max.toFixed(1)} ms`);
}

run().catch((err) => {
  console.error("❌ Benchmark failed:", err);
});
