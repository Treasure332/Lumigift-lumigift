import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { verifyPaystackSignature } from '@/lib/webhook-verify';
import { serverConfig } from '@/lib/config';
import { withRedis } from '@/lib/redis';

const NONCE_TTL_SECONDS = 300;

export async function POST(req: NextRequest) {
  // Buffer the raw body before any JSON parsing so the HMAC is computed over
  // the exact bytes Paystack signed (re-serialisation would break the match).
  const rawBody = await req.text();

  const signature = req.headers.get('x-paystack-signature');

  const isValid = verifyPaystackSignature(
    rawBody,
    signature,
    serverConfig.paystack.secretKey,
  );

  if (!signature || !isValid) {
    return NextResponse.json(
      { error: 'Invalid or missing webhook signature' },
      { status: 401 },
    );
  }

  // Parse only after the signature has been verified.
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON payload' },
      { status: 400 },
    );
  }

  // Derive a nonce from the event id, falling back to a hash of the raw body.
  const eventId =
    typeof payload?.data === 'object' &&
    payload?.data !== null &&
    typeof (payload.data as Record<string, unknown>).id === 'string'
      ? ((payload.data as Record<string, unknown>).id as string)
      : undefined;

  const nonce =
    eventId ??
    createHash('sha256').update(rawBody).digest('hex');

  const nonceKey = `paystack:webhook:nonce:${nonce}`;

  const accepted = await withRedis(async (redis) => {
    const result = await redis.set(nonceKey, '1', {
      NX: true,
      EX: NONCE_TTL_SECONDS,
    });
    return result === 'OK';
  });

  if (!accepted) {
    return NextResponse.json(
      { error: 'Duplicate webhook event (replay detected)' },
      { status: 409 },
    );
  }

  // TODO: dispatch the verified event to the appropriate handler.
  return NextResponse.json({ received: true }, { status: 200 });
}
```

```ts
// src/app/api/v1/webhooks/paystack/route.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHmac } from 'crypto';
import { NextRequest } from 'next/server';

const SECRET = 'test-paystack-secret-key';

const nonceStore = new Map<string, string>();

vi.mock('@/lib/config', () => ({
  serverConfig: {
    paystack: {
      secretKey: SECRET,
    },
  },
}));

vi.mock('@/lib/redis', () => ({
  withRedis: async (
    fn: (redis: {
      set: (
        key: string,
        value: string,
        opts: { NX?: boolean; EX?: number },
      ) => Promise<'OK' | null>;
    }) => Promise<boolean>,
  ) => {
    const redis = {
      set: async (
        key: string,
        value: string,
        opts: { NX?: boolean; EX?: number },
      ): Promise<'OK' | null> => {
        if (opts.NX && nonceStore.has(key)) {
          return null;
        }
        nonceStore.set(key, value);
        return 'OK';
      },
    };
    return fn(redis);
  },
}));

import { POST } from './route';

function sign(body: string): string {
  return createHmac('sha512', SECRET).update(body).digest('hex');
}

function makeRequest(body: string, signature?: string): NextRequest {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (signature !== undefined) {
    headers.set('x-paystack-signature', signature);
  }
  return new NextRequest('http://localhost/api/v1/webhooks/paystack', {
    method: 'POST',
    headers,
    body,
  });
}

describe('POST /api/v1/webhooks/paystack', () => {
  beforeEach(() => {
    nonceStore.clear();
  });

  it('accepts a validly signed webhook', async () => {
    const body = JSON.stringify({
      event: 'charge.success',
      data: { id: 'evt_valid_1' },
    });
    const res = await POST(makeRequest(body, sign(body)));
    expect(res.status).toBe(200);
  });

  it('rejects a webhook with an invalid signature', async () => {
    const body = JSON.stringify({
      event: 'charge.success',
      data: { id: 'evt_invalid_1' },
    });
    const res = await POST(makeRequest(body, 'deadbeef'));
    expect(res.status).toBe(401);
  });

  it('rejects a webhook with a missing signature', async () => {
    const body = JSON.stringify({
      event: 'charge.success',
      data: { id: 'evt_missing_1' },
    });
    const res = await POST(makeRequest(body));
    expect(res.status).toBe(401);
  });

  it('rejects a replayed webhook within the nonce window', async () => {
    const body = JSON.stringify({
      event: 'charge.success',
      data: { id: 'evt_replay_1' },
    });
    const signature = sign(body);

    const first = await POST(makeRequest(body, signature));
    expect(first.status).toBe(200);

    const second = await POST(makeRequest(body, signature));
    expect(second.status).toBe(409);
  });
});