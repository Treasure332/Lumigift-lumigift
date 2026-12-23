// @ts-check
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  packageManager: "npm",
  reporters: ["html", "clear-text", "progress", "dashboard"],
  testRunner: "jest",
  jest: {
    projectType: "custom",
    configFile: "jest.config.js",
    enableFindRelatedTests: true,
  },
  coverageAnalysis: "perTest",
  mutate: [
    "src/server/services/*.ts",
    "!src/server/services/*.d.ts",
  ],
  thresholds: {
    high: 90,
    low: 70,
    break: 70,
  },
  htmlReporter: {
    fileName: "reports/mutation/mutation.html",
  },
  clearTextReporter: {
    reportType: "all",
    allowEmpty: false,
  },
  dashboard: {
    project: "github.com/joekeyz8/Lumigift-lumigift",
    version: "main",
  },
  timeoutMS: 60000,
  concurrency: 2,
};

module.exports = config;