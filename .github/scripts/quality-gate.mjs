import { pathToFileURL } from "node:url";

export function qualityGateFailure({ detectionOk, required, result }) {
  if (detectionOk !== "true")
    return "Change detection did not complete successfully.";
  if (required === "true" && result !== "success")
    return `Verification was required but finished with: ${result}.`;
  if (required !== "true" && required !== "false")
    return "The required-verification decision is missing or invalid.";
  if (required === "false" && result !== "skipped" && result !== "success")
    return `Verification was unnecessary, but its result was: ${result}.`;
  return null;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const failure = qualityGateFailure({
    detectionOk: process.env.DETECTION_OK,
    required: process.env.VERIFICATION_REQUIRED,
    result: process.env.VERIFICATION_RESULT,
  });

  if (failure) {
    console.error(failure);
    process.exitCode = 1;
  } else {
    console.log(
      `Quality gate passed (verification result: ${process.env.VERIFICATION_RESULT}).`,
    );
  }
}
