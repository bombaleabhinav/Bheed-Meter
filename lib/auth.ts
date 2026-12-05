export const AUTH_COOKIE = "bm_manager";

export function managerPasscode(): string {
  return process.env.MANAGER_PASSCODE?.trim() || "metro123";
}

/** Cookie value = SHA-256 of the passcode (works on Edge + Node). */
export async function authToken(passcode: string = managerPasscode()): Promise<string> {
  const data = new TextEncoder().encode(`bheedmeter:${passcode}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function isAuthed(cookieValue: string | undefined | null): Promise<boolean> {
  if (!cookieValue) return false;
  return cookieValue === (await authToken());
}

/** Only same-site /manager paths are valid post-login targets (prevents open redirects). */
export function safeNextPath(raw: string | null | undefined): string {
  return raw && raw.startsWith("/manager") && !raw.startsWith("//") && !raw.startsWith("/manager/login") ? raw : "/manager";
}
