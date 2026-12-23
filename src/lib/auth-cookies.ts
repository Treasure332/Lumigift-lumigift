import type { NextResponse } from "next/server";

export const SESSION_COOKIE_NAME = "__Secure-next-auth.session-token";
export const CALLBACK_COOKIE_NAME = "__Secure-next-auth.callback-url";
export const NEXTAUTH_CSRF_COOKIE_NAME = "__Secure-next-auth.csrf-token";
export const CSRF_COOKIE_NAME = "__Secure-csrf-token";

export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: true,
  path: "/",
};

export const CSRF_COOKIE_OPTIONS = {
  httpOnly: false,
  sameSite: "strict" as const,
  secure: true,
  path: "/",
};

export function setSessionCookie(response: NextResponse, value: string, maxAge: number): void {
  response.cookies.set(SESSION_COOKIE_NAME, value, {
    ...SESSION_COOKIE_OPTIONS,
    maxAge,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    ...SESSION_COOKIE_OPTIONS,
    maxAge: 0,
  });
}
