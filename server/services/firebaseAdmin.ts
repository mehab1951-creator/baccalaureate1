import jwt, { type JwtPayload } from 'jsonwebtoken';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

const ALLOWED_ADMIN_EMAILS = new Set(
  [
    'mehab1951@gmail.com',
    ...(process.env.ADMIN_GOOGLE_EMAIL?.split(',') || []),
  ]
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);

export interface VerifiedFirebaseToken extends JwtPayload {
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function fetchFirebasePublicCerts(
  forceRefresh = false
): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && certsExpiresAt > now && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }

  const res = await fetch(FIREBASE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase certs (${res.status})`);
  }

  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
  const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;

  cachedCerts = certs;
  certsExpiresAt = Date.now() + Math.max(60, maxAgeSec) * 1000;
  return cachedCerts;
}

export async function verifyFirebaseAdminToken(
  idToken: string
): Promise<VerifiedFirebaseToken> {
  const decodedComplete = jwt.decode(idToken, { complete: true });
  if (
    !decodedComplete ||
    typeof decodedComplete !== 'object' ||
    decodedComplete.header.alg !== 'RS256' ||
    typeof decodedComplete.header.kid !== 'string' ||
    !decodedComplete.header.kid
  ) {
    throw new Error('INVALID_FIREBASE_TOKEN_HEADER');
  }

  const kid = decodedComplete.header.kid;
  let certs = await fetchFirebasePublicCerts(false);
  let publicCert = certs[kid];
  if (!publicCert) {
    certs = await fetchFirebasePublicCerts(true);
    publicCert = certs[kid];
  }
  if (!publicCert) {
    throw new Error('UNKNOWN_FIREBASE_KEY_ID');
  }

  const projectId = firebaseConfig.projectId;
  const payload = jwt.verify(idToken, publicCert, {
    algorithms: ['RS256'],
    audience: projectId,
    issuer: `https://securetoken.google.com/${projectId}`,
  }) as JwtPayload;

  if (
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    payload.sub.length > 128
  ) {
    throw new Error('INVALID_FIREBASE_SUBJECT');
  }

  const email =
    typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!payload.email_verified || !email || !ALLOWED_ADMIN_EMAILS.has(email)) {
    throw new Error('FORBIDDEN_ADMIN_EMAIL');
  }

  return {
    ...payload,
    uid: payload.sub,
    email,
    email_verified: true,
  };
}
