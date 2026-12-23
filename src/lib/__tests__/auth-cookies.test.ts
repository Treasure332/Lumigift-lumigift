/**
 * @jest-environment node
 */

import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import {
  CALLBACK_COOKIE_NAME,
  CSRF_COOKIE_OPTIONS,
  NEXTAUTH_CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  clearSessionCookie,
  setSessionCookie,
} from "@/lib/auth-cookies";

describe("NextAuth cookie security", () => {
  const cookies = authOptions.cookies!;

  it("uses a Secure, HttpOnly, SameSite=Strict prefixed session cookie", () => {
    expect(cookies.sessionToken?.name).toBe(SESSION_COOKIE_NAME);
    expect(SESSION_COOKIE_NAME).toMatch(/^__Secure-/);
    expect(cookies.sessionToken?.options).toMatchObject({
      httpOnly: true,
      sameSite: "strict",
      secure: true,
    });
  });

  it("uses a Secure prefixed callback cookie", () => {
    expect(cookies.callbackUrl?.name).toBe(CALLBACK_COOKIE_NAME);
    expect(CALLBACK_COOKIE_NAME).toMatch(/^__Secure-/);
    expect(cookies.callbackUrl?.options).toMatchObject({
      httpOnly: true,
      sameSite: "strict",
      secure: true,
    });
  });

  it("uses a browser-readable Secure, SameSite=Strict CSRF cookie", () => {
    expect(cookies.csrfToken?.name).toBe(NEXTAUTH_CSRF_COOKIE_NAME);
    expect(NEXTAUTH_CSRF_COOKIE_NAME).toMatch(/^__Secure-/);
    expect(cookies.csrfToken?.options).toMatchObject({
      httpOnly: false,
      sameSite: "strict",
      secure: true,
    });
    expect(CSRF_COOKIE_OPTIONS).toMatchObject({
      httpOnly: false,
      sameSite: "strict",
      secure: true,
    });
  });

  it("sets and clears the session with secure response cookie headers", () => {
    const response = NextResponse.json({});
    setSessionCookie(response, "test-session-token", 60);
    const setCookieHeader = response.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain(`${SESSION_COOKIE_NAME}=test-session-token`);
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    expect(setCookieHeader.toLowerCase()).toContain("secure");
    expect(setCookieHeader.toLowerCase()).toContain("samesite=strict");

    const clearedResponse = NextResponse.json({});
    clearSessionCookie(clearedResponse);
    const clearCookieHeader = clearedResponse.headers.get("set-cookie") ?? "";
    expect(clearCookieHeader).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(clearCookieHeader.toLowerCase()).toContain("max-age=0");
    expect(clearCookieHeader.toLowerCase()).toContain("secure");
    expect(clearCookieHeader.toLowerCase()).toContain("samesite=strict");
  });
});
