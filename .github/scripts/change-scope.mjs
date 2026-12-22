import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const truth = "true";

export function comparisonForEvent(eventName, event) {
  if (eventName === "workflow_dispatch") return { full: true };
  if (eventName === "pull_request") {
    const base = event.pull_request?.base?.sha;
    const head = event.pull_request?.head?.sha;
    return base && head ? { base, head } : null;
  }
  if (eventName === "push") {
    const head = event.after;
    if (event.deleted || !head || /^0+$/u.test(head)) return null;
    const before = event.before;
    return before && !/^0+$/u.test(before)
      ? { base: before, head }
      : { fallbackToMain: true, head };
  }
  return null;
}

export function classifyPaths(paths) {
  let backend = false;
  let customer = false;
  let admin = false;

  for (const path of paths) {
    if (path.startsWith("Greenmince_FrontendCustomer/")) customer = true;
    else if (path.startsWith("Greenmince_FrontendAdmin/")) admin = true;
    else if (path.startsWith("docs/api/")) {
      backend = true;
      customer = true;
      admin = true;
    } else if (
      path === ".nvmrc" ||
      path.startsWith(".github/workflows/") ||
      path === ".gitignore"
    ) {
      backend = true;
      customer = true;
      admin = true;
    } else if (
      path.startsWith("Greenmince_Backend/tests/") ||
      path.startsWith("Greenmince_Backend/scripts/")
    ) {
      backend = true;
    } else if (path.startsWith("Greenmince_Backend/src/")) {
      backend = true;
      customer = true;
      admin = true;
    } else if (
      path === "Greenmince_Backend/package.json" ||
      path === "Greenmince_Backend/package-lock.json" ||
      path === "Greenmince_Backend/vitest.config.js" ||
      path.startsWith("Greenmince_Backend/eslint.") ||
      path.startsWith("Greenmince_Backend/prettier.")
    ) {
      backend = true;
      customer = true;
      admin = true;
    } else if (path.startsWith("docs/") || path.endsWith(".md")) {
      // Business and design documents do not feed executable validation.
    } else {
      // Unknown root/shared inputs are treated conservatively.
      backend = true;
      customer = true;
      admin = true;
    }
  }

  return { backend, customer, admin };
}

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeOutputs(values) {
  const output = process.env.GITHUB_OUTPUT;
  if (!output)
    throw new Error("GITHUB_OUTPUT is required by the workflow runner.");
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  appendFileSync(output, `${lines.join("\n")}\n`);
}

async function main() {
  const eventName = process.env.GITHUB_EVENT_NAME;
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const comparison = comparisonForEvent(eventName, event);
  if (comparison?.full) {
    writeOutputs({ backend: truth, customer: truth, admin: truth, detection_ok: truth });
    return;
  }
  if (!comparison)
    throw new Error(`No safe comparison range is available for ${eventName}.`);

  let base = comparison.base;
  if (comparison.fallbackToMain) {
    try {
      base = git(["merge-base", "origin/main", comparison.head]);
    } catch {
      throw new Error(
        "First branch push could not be compared with origin/main.",
      );
    }
  }

  try {
    git(["cat-file", "-e", `${base}^{commit}`]);
    git(["cat-file", "-e", `${comparison.head}^{commit}`]);
  } catch {
    throw new Error("Comparison commit is unavailable in the checkout.");
  }

  const changed = execFileSync(
    "git",
    ["diff", "--name-only", "-z", "--no-renames", base, comparison.head],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  )
    .split("\0")
    .filter(Boolean);
  const scope = classifyPaths(changed);
  writeOutputs({
    backend: String(scope.backend),
    customer: String(scope.customer),
    admin: String(scope.admin),
    detection_ok: truth,
  });
  console.log(
    `Detected ${changed.length} changed path(s); backend=${scope.backend}, customer=${scope.customer}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    try {
      writeOutputs({ backend: truth, customer: truth, admin: truth, detection_ok: "false" });
    } catch (outputError) {
      console.error(
        `Could not write conservative change outputs: ${outputError.message}`,
      );
    }
    console.error(
      `Change detection failed; both verification suites will run: ${error.message}`,
    );
    process.exitCode = 1;
  });
