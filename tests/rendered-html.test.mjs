import assert from "node:assert/strict";
import test from "node:test";

async function importServer() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  return import(workerUrl.href);
}

async function render() {
  const { default: worker } = await importServer();

  return worker.fetch(
    new Request("http://localhost/", {
      headers: {
        accept: "text/html",
        host: "localhost",
      },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("production bundle preserves Agents SDK callback class names", async () => {
  const server = await importServer();
  assert.equal(server.ResearchAgent.name, "ResearchAgent");
  assert.equal(
    server.ResearchExecutionWorkflow.name,
    "ResearchExecutionWorkflow",
  );
});

test("renders the complete policy product with production metadata", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Opportunity Policy Twin<\/title>/i);
  assert.match(html, /Evidence before/);
  assert.match(html, /Interactive conceptual policy space/);
  assert.match(html, /Illustrative only/);
  assert.match(html, /Help families move/);
  assert.match(html, /Create opportunity in place/);
  assert.match(html, /Build credible evaluation/);
  assert.match(html, /Build the policy portfolio/);
  assert.match(html, /Interrogate the priority frontier/);
  assert.match(html, /2026 connection candidates/);
  assert.match(html, /Connection frontier · January 2026/);
  assert.match(html, /Rank uncertainty, not just tracts\./);
  assert.match(html, /Loading 512 joint posterior draws/);
  assert.match(html, /Structure the question\. Query the evidence\./);
  assert.match(html, /Loading the checksummed research catalog/);
  assert.match(html, /Evidence flight recorder/);
  assert.match(html, /Query digest/);
  assert.match(html, /\/api\/data-engine\/health/);
  assert.match(html, /\/api\/data-engine\/query/);
  assert.match(html, /not a durable audit trail/i);
  assert.match(html, /Make privacy/);
  assert.match(html, /\/og\.png/);
  assert.doesNotMatch(html, /codex-preview|SkeletonPreview|react-loading-skeleton/);
});

test("server output keeps evidence boundaries and disclaimer visible", async () => {
  const response = await render();
  const html = await response.text();
  assert.match(html, /Observed/);
  assert.match(html, /Causal/);
  assert.match(html, /Modeled/);
  assert.match(html, /Selection ≠ treatment effect/);
  assert.match(html, /not affiliated with or endorsed by/i);
  assert.match(html, /Opportunity Insights/);
  assert.match(html, /U\.S\. Census Bureau/);
});
