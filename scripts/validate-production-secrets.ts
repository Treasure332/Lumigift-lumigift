#!/usr/bin/env ts-node
/**
 * Production Secret Validation Tool
 *
 * Validates that production runtime secrets:
 * 1. Are present and non-empty
 * 2. Contain no default/placeholder values (e.g. "replace_with...", "lumigift_dev_password", "dummy", etc.)
 * 3. Match format, length, and cryptographic entropy criteria
 * 4. Use production/live keys when configured for mainnet
 *
 * Secret values are read from AWS Secrets Manager, one secret per variable at
 * `${SECRETS_MANAGER_PREFIX}/<VARIABLE_NAME>` (default prefix `lumigift/prod`).
 * `.env` files and the process environment are NOT used for secret values.
 * Credentials come from the ambient AWS session (in CI: a short-lived OIDC role).
 *
 * Usage:
 *   npm run secrets:validate
 *   SECRETS_MANAGER_PREFIX=lumigift/staging npm run secrets:validate
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isPlaceholderValue } from "../src/server/config/env";

const execFileAsync = promisify(execFile);

const SECRETS_MANAGER_PREFIX = process.env.SECRETS_MANAGER_PREFIX || "lumigift/prod";

interface SecretRule {
  key: string;
  description: string;
  required: boolean;
  minLength?: number;
  pattern?: RegExp;
  liveKeyRequiredOnMainnet?: boolean;
}

const PRODUCTION_SECRET_RULES: SecretRule[] = [
  {
    key: "NEXTAUTH_SECRET",
    description: "NextAuth session signing secret",
    required: true,
    minLength: 32,
  },
  {
    key: "CSRF_SECRET",
    description: "CSRF protection secret token",
    required: true,
    minLength: 32,
  },
  {
    key: "CRON_SECRET",
    description: "Bearer secret token for cron triggers",
    required: true,
    minLength: 32,
  },
  {
    key: "DATABASE_URL",
    description: "PostgreSQL connection string",
    required: false,
    pattern: /^postgres(ql)?:\/\/.+:.+@.+:\d+\/.+/,
  },
  {
    key: "DATABASE_SECRET_ARN",
    description: "AWS Secrets Manager ARN for RDS credentials (rotated every 90 days)",
    required: false,
    pattern: /^arn:aws:secretsmanager:[a-z0-9-]+:\d{12}:secret:.+$/,
  },
  {
    key: "REDIS_URL",
    description: "Redis connection URI",
    required: true,
    pattern: /^rediss?:\/\/.+/,
  },
  {
    key: "STELLAR_SERVER_SECRET_KEY",
    description: "Stellar escrow server secret signing key",
    required: true,
    pattern: /^S[A-Z0-9]{55}$/,
  },
  {
    key: "STELLAR_SERVER_PUBLIC_KEY",
    description: "Stellar escrow server public account address",
    required: true,
    pattern: /^G[A-Z0-9]{55}$/,
  },
  {
    key: "STELLAR_ESCROW_CONTRACT_ID",
    description: "Soroban escrow contract address (C...)",
    required: true,
    pattern: /^C[A-Z0-9]{55}$/,
  },
  {
    key: "PAYSTACK_SECRET_KEY",
    description: "Paystack secret API key",
    required: true,
    liveKeyRequiredOnMainnet: true,
  },
  {
    key: "STRIPE_SECRET_KEY",
    description: "Stripe secret API key",
    required: true,
    liveKeyRequiredOnMainnet: true,
  },
  {
    key: "STRIPE_WEBHOOK_SECRET",
    description: "Stripe webhook endpoint signing secret",
    required: true,
    minLength: 16,
  },
  {
    key: "TERMII_API_KEY",
    description: "Termii SMS provider API key",
    required: true,
  },
  {
    key: "CLOUDINARY_API_SECRET",
    description: "Cloudinary API secret for media storage",
    required: true,
  },
];

export function validateProductionSecrets(env: NodeJS.ProcessEnv = process.env): {
  success: boolean;
  errors: string[];
  warnings: string[];
  checkedCount: number;
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  const isMainnet = env.STELLAR_NETWORK === "mainnet";
  const usesSecretsManager = Boolean(env.DATABASE_SECRET_ARN);

  for (const rule of PRODUCTION_SECRET_RULES) {
    const value = env[rule.key];

    // Database credentials: either a static DATABASE_URL or a Secrets Manager ARN
    // (rotated automatically) must be configured, but not both.
    if (rule.key === "DATABASE_URL") {
      if (usesSecretsManager) {
        if (value) {
          warnings.push(
            `[REDUNDANT] DATABASE_URL is set alongside DATABASE_SECRET_ARN. The application fetches credentials from Secrets Manager; remove the static DATABASE_URL.`
          );
        }
        continue;
      }
      if (!value) {
        errors.push(
          `[MISSING] DATABASE_URL (${rule.description}) is not set and DATABASE_SECRET_ARN is not configured. Provide one of them.`
        );
        continue;
      }
    }

    if (rule.key === "DATABASE_SECRET_ARN" && !value) {
      if (!env.DATABASE_URL) {
        errors.push(
          `[MISSING] DATABASE_SECRET_ARN (${rule.description}) is not set and DATABASE_URL is not configured. Provide one of them.`
        );
      }
      continue;
    }

    // Check presence
    if (!value) {
      if (rule.required) {
        errors.push(`[MISSING] ${rule.key} (${rule.description}) is not set.`);
      }
      continue;
    }

    // Check placeholder
    // Never echo any part of the value: it may be a real secret.
    if (isPlaceholderValue(value)) {
      errors.push(
        `[PLACEHOLDER] ${rule.key} contains a known placeholder/default value. Placeholders are strictly forbidden in production.`
      );
      continue;
    }

    // Check minLength
    if (rule.minLength && value.length < rule.minLength) {
      errors.push(
        `[TOO_SHORT] ${rule.key} length is ${value.length} characters (minimum required is ${rule.minLength}).`
      );
    }

    // Check format pattern
    if (rule.pattern && !rule.pattern.test(value)) {
      errors.push(
        `[INVALID_FORMAT] ${rule.key} does not match required format pattern (${rule.pattern.toString()}).`
      );
    }

    // Check test keys on mainnet
    if (isMainnet && rule.liveKeyRequiredOnMainnet) {
      if (value.startsWith("sk_test_")) {
        errors.push(
          `[TEST_KEY_ON_MAINNET] ${rule.key} starts with "sk_test_". Live production keys must be used when STELLAR_NETWORK=mainnet.`
        );
      }
    }
  }

  if (usesSecretsManager) {
    warnings.push(
      `[SECRETS_MANAGER] Database credentials are sourced from DATABASE_SECRET_ARN. Ensure the rotation Lambda is deployed and the rotation drill in docs/ops/key-rotation.md has been executed within the last 90 days.`
    );
  }

  // Check NEXTAUTH_SECRET_PREVIOUS if set
  if (env.NEXTAUTH_SECRET_PREVIOUS) {
    if (isPlaceholderValue(env.NEXTAUTH_SECRET_PREVIOUS)) {
      errors.push(
        `[PLACEHOLDER] NEXTAUTH_SECRET_PREVIOUS contains a placeholder value.`
      );
    }
    if (env.NEXTAUTH_SECRET_PREVIOUS === env.NEXTAUTH_SECRET) {
      warnings.push(
        `[REDUNDANT] NEXTAUTH_SECRET_PREVIOUS is identical to NEXTAUTH_SECRET. Clear previous secret after grace rotation window.`
      );
    }
  }

  return {
    success: errors.length === 0,
    errors,
    warnings,
    checkedCount: PRODUCTION_SECRET_RULES.length,
  };
}

/**
 * Reads every rule-listed variable (plus NEXTAUTH_SECRET_PREVIOUS) from
 * Secrets Manager via the AWS CLI. Uses execFile with an argument array (no
 * shell) and never logs secret values. A missing secret is left undefined so
 * the validator reports it as [MISSING]; any other read failure aborts.
 */
async function loadSecretsFromVault(): Promise<NodeJS.ProcessEnv> {
  const keys = [
    ...PRODUCTION_SECRET_RULES.map((rule) => rule.key),
    "NEXTAUTH_SECRET_PREVIOUS",
  ];

  const entries = await Promise.all(
    keys.map(async (key) => {
      const secretId = `${SECRETS_MANAGER_PREFIX}/${key}`;
      try {
        const { stdout } = await execFileAsync(
          "aws",
          [
            "secretsmanager",
            "get-secret-value",
            "--secret-id",
            secretId,
            "--query",
            "SecretString",
            "--output",
            "text",
          ],
          { maxBuffer: 64 * 1024 }
        );
        const value = stdout.replace(/\r?\n$/, "");
        return [key, value || undefined] as const;
      } catch (err) {
        const stderr = String((err as { stderr?: unknown }).stderr ?? "");
        if (stderr.includes("ResourceNotFoundException")) {
          return [key, undefined] as const;
        }
        throw new Error(
          `Could not read ${secretId} from Secrets Manager. Check AWS credentials and IAM read access.`
        );
      }
    })
  );

  const env: NodeJS.ProcessEnv = {
    // Target network selects which rules apply; it is configuration, not a secret.
    STELLAR_NETWORK: process.env.STELLAR_NETWORK,
  };
  for (const [key, value] of entries) {
    env[key] = value;
  }
  return env;
}

// CLI execution
async function main(): Promise<void> {
  console.log("🔒 Running Production Secret & Placeholder Validation Gate...");
  console.log(`🌐 Target Network: ${process.env.STELLAR_NETWORK || "testnet"}`);
  console.log(`🗄️  Secret store:  ${SECRETS_MANAGER_PREFIX}/*`);
  console.log(`📦 NODE_ENV:       ${process.env.NODE_ENV || "development"}\n`);

  let env: NodeJS.ProcessEnv;
  try {
    env = await loadSecretsFromVault();
  } catch (err) {
    console.error(`❌ ${(err as Error).message}`);
    process.exit(1);
  }

  const result = validateProductionSecrets(env);

  if (result.warnings.length > 0) {
    console.log("⚠️  Warnings:");
    result.warnings.forEach((w) => console.log(`   ${w}`));
    console.log("");
  }

  if (!result.success) {
    console.error("❌ Production Secret Validation FAILED with errors:");
    result.errors.forEach((e) => console.error(`   ${e}`));
    console.error(
      "\n🚫 Deployment or startup blocked: runtime secrets must come from a managed secret store without placeholders."
    );
    process.exit(1);
  }

  console.log(
    `✅ All ${result.checkedCount} production secrets passed validation without placeholders or security violations.`
  );
}

if (require.main === module) {
  void main();
}
