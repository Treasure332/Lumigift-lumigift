/**
 * POST /api/v1/users/me/data-export
 *
 * Canonical data-subject export endpoint. The original /export path remains
 * as a backwards-compatible alias and handles the implementation.
 */
import { NextRequest } from "next/server";
import { POST as createExport } from "../export/route";

export async function POST(req: NextRequest): Promise<Response> {
  return createExport(req);
}
