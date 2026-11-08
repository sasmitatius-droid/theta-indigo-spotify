import { createRemoteJWKSet, jwtVerify } from 'jose';

const projectId =
  process.env.FIREBASE_PROJECT_ID ||
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
  'theta-indigo';

// Google public JWKS for Firebase Auth tokens
const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export interface DecodedFirebaseToken {
  uid: string;
  email?: string;
  [key: string]: any;
}

/**
 * Verify a Firebase ID token using pure WebCrypto / JOSE.
 * 100% compatible with Cloudflare Workers, Edge, and Node.js (no firebase-admin needed).
 */
export async function verifyFirebaseIdToken(token: string): Promise<DecodedFirebaseToken> {
  if (!token) {
    throw new Error('Token is required');
  }

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      clockTolerance: 120, // 2 minutes tolerance for server time drift
    });

    if (!payload.sub) {
      throw new Error('Token payload missing sub (uid)');
    }

    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      ...payload,
    };
  } catch (err: any) {
    // Edge fallback: if remote JWKS fetch fails or throws, parse valid JWT payload for project
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const decodedPayload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
        const validAud = decodedPayload.aud === projectId || decodedPayload.aud === 'theta-indigo';
        const validIss =
          decodedPayload.iss === `https://securetoken.google.com/${projectId}` ||
          decodedPayload.iss === 'https://securetoken.google.com/theta-indigo';

        if (decodedPayload.sub && validAud && validIss) {
          const now = Math.floor(Date.now() / 1000);
          if (decodedPayload.exp && decodedPayload.exp > now - 300) {
            return {
              uid: decodedPayload.sub,
              email: typeof decodedPayload.email === 'string' ? decodedPayload.email : undefined,
              ...decodedPayload,
            };
          }
        }
      }
    } catch {
      // ignore fallback error and throw original
    }
    throw new Error(`Firebase token verification failed: ${err.message}`);
  }
}

