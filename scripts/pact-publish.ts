/**
 * Publish consumer pact files to the Pact Broker / PactFlow.
 *
 * Required env (set as CI secrets, never committed):
 *   PACT_BROKER_BASE_URL  e.g. https://your-broker.example.com
 *   PACT_BROKER_TOKEN     broker read/write token
 *   GITHUB_SHA            consumer version
 *   GITHUB_REF_NAME       branch name (optional)
 *
 * Exits 0 without publishing when PACT_BROKER_BASE_URL is unset, so local
 * runs and forks without broker access are not blocked.
 */

import path from "path";
import { Publisher } from "@pact-foundation/pact";

async function main(): Promise<void> {
  const brokerUrl = process.env.PACT_BROKER_BASE_URL;
  if (!brokerUrl) {
    console.log("PACT_BROKER_BASE_URL not set — skipping pact publish.");
    return;
  }

  const consumerVersion = process.env.GITHUB_SHA;
  if (!consumerVersion) {
    throw new Error("GITHUB_SHA must be set to publish pacts");
  }

  await new Publisher({
    pactFilesOrDirs: [path.resolve(process.cwd(), "pacts")],
    pactBroker: brokerUrl,
    pactBrokerToken: process.env.PACT_BROKER_TOKEN,
    consumerVersion,
    branch: process.env.GITHUB_REF_NAME,
    logLevel: "warn",
  }).publishPacts();

  console.log("Pacts published to broker.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
