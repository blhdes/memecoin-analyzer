import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

// Phase 8: one user (you), one password. The password itself is never stored: only an scrypt hash
// in .env (WEB_PASSWORD_HASH), written by `npm run password`. Sessions live in memory: restarting
// the web service logs you out, which is fine for a personal panel.

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;
const SESSION_DAYS = 30;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || n === undefined || r === undefined || p === undefined || salt === undefined || hash === undefined) {
    throw new Error("WEB_PASSWORD_HASH has an unknown format: run `npm run password` again");
  }
  const expected = Buffer.from(hash, "base64");
  const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return timingSafeEqual(actual, expected);
}

export function createAuth(passwordHash: string) {
  const sessions = new Map<string, number>(); // token → expiry (ms)
  let failures = 0;
  let lockedUntil = 0;

  return {
    maxAgeSeconds: SESSION_DAYS * 24 * 3600,
    /** Returns a new session token, "locked" while too many wrong passwords, or "wrong". */
    login(password: string): { ok: true; token: string } | { ok: false; reason: "wrong" | "locked"; retryInMin?: number } {
      const now = Date.now();
      if (now < lockedUntil) return { ok: false, reason: "locked", retryInMin: Math.ceil((lockedUntil - now) / 60_000) };
      if (!verifyPassword(password, passwordHash)) {
        failures += 1;
        console.warn(`[web] wrong password (${failures}/${MAX_FAILURES})`);
        if (failures >= MAX_FAILURES) {
          failures = 0;
          lockedUntil = now + LOCK_MINUTES * 60_000;
          console.warn(`[web] login locked for ${LOCK_MINUTES} min`);
        }
        return { ok: false, reason: "wrong" };
      }
      failures = 0;
      const token = randomBytes(32).toString("base64url");
      sessions.set(token, now + SESSION_DAYS * 24 * 3600_000);
      return { ok: true, token };
    },
    isValid(token: string | undefined): boolean {
      if (token === undefined) return false;
      const expiry = sessions.get(token);
      if (expiry === undefined) return false;
      if (expiry < Date.now()) {
        sessions.delete(token);
        return false;
      }
      return true;
    },
    logout(token: string | undefined): void {
      if (token !== undefined) sessions.delete(token);
    },
  };
}
