import { SignJWT, jwtVerify, base64url } from 'jose';

const encoder = new TextEncoder();
const audience = 'twiggy-commerce';
const issuer = 'twiggy-genie';

function sessionKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Set SESSION_SECRET to a random secret.');
  return encoder.encode(secret);
}

export function issueToken(secret, userId, ttl) {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(sessionKey(secret));
}

export async function userFromToken(secret, token) {
  if (!token || token.length > 2048) return null;
  try {
    const { payload } = await jwtVerify(token, sessionKey(secret), {
      algorithms: ['HS256'], issuer, audience,
    });
    return typeof payload.sub === 'string' && /^[a-f0-9]{64}$/.test(payload.sub)
      ? payload.sub : null;
  } catch {
    return null;
  }
}

export async function passwordDigest(password, salt = base64url.encode(crypto.getRandomValues(new Uint8Array(16)))) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', salt: base64url.decode(salt), iterations: 100_000, hash: 'SHA-256',
  }, key, 256);
  return { salt, digest: base64url.encode(new Uint8Array(bits)) };
}

export async function passwordMatches(candidate, record) {
  const actual = await passwordDigest(candidate, record.salt);
  const left = base64url.decode(actual.digest);
  const right = base64url.decode(record.digest);
  if (left.length !== right.length) return false;
  // The Workers timing-safe primitive compares the fixed-length digests.
  return crypto.subtle.timingSafeEqual(left, right);
}
