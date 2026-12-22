import test from "node:test";
import assert from "node:assert/strict";
import { classifyPaths, comparisonForEvent } from "./change-scope.mjs";
import { qualityGateFailure } from "./quality-gate.mjs";

test("customer source and image changes run customer checks only", () => {
  assert.deepEqual(
    classifyPaths([
      "Greenmince_FrontendCustomer/src/pages/home/HomePage.jsx",
      "Greenmince_FrontendCustomer/src/assets/images/home/hero.webp",
    ]),
    { backend: false, customer: true, admin: false },
  );
});

test("backend test changes run backend checks only", () => {
  assert.deepEqual(
    classifyPaths(["Greenmince_Backend/tests/integration/cart/race.test.js"]),
    {
      backend: true,
      customer: false,
      admin: false,
    },
  );
});

test("backend runtime, shared API contracts and workflow changes run both suites", () => {
  for (const path of [
    "Greenmince_Backend/src/modules/cart/cart.service.js",
    "docs/api/openapi.json",
    ".github/workflows/backend-ci.yml",
  ])
    assert.deepEqual(
      classifyPaths([path]),
      { backend: true, customer: true, admin: true },
      path,
    );
});

test("documentation-only changes do not request expensive quality suites", () => {
  assert.deepEqual(
    classifyPaths([
      "docs/business/10-step-33-customer-frontend-architecture.md",
    ]),
    { backend: false, customer: false, admin: false },
  );
  assert.deepEqual(
    classifyPaths(["Greenmince_Backend/README.md", "README.md"]),
    {
      backend: false,
      customer: false,
      admin: false,
    },
  );
});

test("mixed changes combine suite requirements", () => {
  assert.deepEqual(
    classifyPaths([
      "Greenmince_Backend/tests/unit/orders/checkout.test.js",
      "Greenmince_FrontendCustomer/src/App.jsx",
    ]),
    { backend: true, customer: true, admin: false },
  );
});

test("administrator-only and shared contract changes run the right suites", () => {
  assert.deepEqual(classifyPaths(["Greenmince_FrontendAdmin/src/main.jsx"]), {
    backend: false,
    customer: false,
    admin: true,
  });
  assert.deepEqual(classifyPaths(["docs/api/frontend-contracts.md"]), {
    backend: true,
    customer: true,
    admin: true,
  });
});

test("pull requests compare the complete base and head trees", () => {
  assert.deepEqual(
    comparisonForEvent("pull_request", {
      pull_request: { base: { sha: "base-sha" }, head: { sha: "head-sha" } },
    }),
    { base: "base-sha", head: "head-sha" },
  );
});

test("first pushes use main as baseline, while unavailable refs remain uncertain", () => {
  assert.deepEqual(
    comparisonForEvent("push", { before: "0".repeat(40), after: "head-sha" }),
    { fallbackToMain: true, head: "head-sha" },
  );
  assert.equal(comparisonForEvent("push", { before: "base-sha" }), null);
  assert.deepEqual(comparisonForEvent("workflow_dispatch", {}), { full: true });
});

test("quality gates pass legitimate skips and successful verification only", () => {
  assert.equal(
    qualityGateFailure({
      detectionOk: "true",
      required: "false",
      result: "skipped",
    }),
    null,
  );
  assert.equal(
    qualityGateFailure({
      detectionOk: "true",
      required: "true",
      result: "success",
    }),
    null,
  );
});

test("quality gates fail on detection errors, required skips, failures and cancellation", () => {
  for (const result of ["skipped", "failure", "cancelled"])
    assert.ok(
      qualityGateFailure({ detectionOk: "true", required: "true", result }),
    );
  assert.ok(
    qualityGateFailure({
      detectionOk: "false",
      required: "false",
      result: "skipped",
    }),
  );
  assert.ok(
    qualityGateFailure({
      detectionOk: "true",
      required: "false",
      result: "cancelled",
    }),
  );
});
