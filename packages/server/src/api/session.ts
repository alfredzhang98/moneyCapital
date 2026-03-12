import { config, getRestBaseUrl } from '../config.js';
import { logger } from '../logger.js';

interface SessionTokens {
  cst: string;
  securityToken: string;
  lastUsed: number;
}

const SESSION_REFRESH_THRESHOLD_MS = 8 * 60 * 1000; // 8 minutes
const MIN_RETRY_INTERVAL_MS = 30_000; // Don't retry more than once per 30s

let session: SessionTokens | null = null;
let lastAttempt = 0;
let consecutiveFailures = 0;
let _streamingHost: string | null = null;
/** Pending session creation promise — prevents concurrent createSession() calls */
let sessionPending: Promise<SessionTokens> | null = null;

export async function createSession(): Promise<SessionTokens> {
  // Prevent rapid-fire retries that cause 429
  const now = Date.now();
  const backoffMs = Math.min(MIN_RETRY_INTERVAL_MS * Math.pow(2, consecutiveFailures), 5 * 60 * 1000);
  if (now - lastAttempt < backoffMs && consecutiveFailures > 0) {
    throw new Error(`Session retry too soon (waiting ${Math.round(backoffMs / 1000)}s backoff)`);
  }
  lastAttempt = now;

  const baseUrl = getRestBaseUrl();
  logger.info(`Creating Capital.com session (${config.capitalEnv})...`);

  const res = await fetch(`${baseUrl}/api/v1/session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CAP-API-KEY': config.capitalApiKey,
    },
    body: JSON.stringify({
      identifier: config.capitalIdentifier,
      password: config.capitalPassword,
    }),
  });

  // Read body first (can only read once)
  const bodyText = await res.text();

  if (!res.ok) {
    consecutiveFailures++;
    throw new Error(`Session creation failed (${res.status}): ${bodyText}`);
  }

  const cst = res.headers.get('CST');
  const securityToken = res.headers.get('X-SECURITY-TOKEN');

  if (!cst || !securityToken) {
    consecutiveFailures++;
    throw new Error('Missing CST or X-SECURITY-TOKEN in response headers');
  }

  session = { cst, securityToken, lastUsed: Date.now() };
  consecutiveFailures = 0;

  // Parse body for streaming host
  try {
    const body = JSON.parse(bodyText);
    if (body.streamingHost) {
      _streamingHost = body.streamingHost;
      logger.info(`Streaming host from API: ${_streamingHost}`);
    }
  } catch {}

  // After session creation, switch to the first available account
  // This fixes "error.null.accountId" on demo accounts
  try {
    await switchToFirstAccount(baseUrl, session);
  } catch (err) {
    logger.warn(`Account switch failed (non-fatal): ${String(err)}`);
  }

  logger.info('Capital.com session created successfully');
  return session;
}

/**
 * Get the WebSocket streaming host URL returned by the session API.
 * Falls back to config-based URL if not available.
 */
export function getStreamingHost(): string | null {
  return _streamingHost;
}

/**
 * Capital.com requires switching to a specific sub-account (CFD) after login.
 * Without this, API calls return "error.null.accountId".
 */
async function switchToFirstAccount(baseUrl: string, tokens: SessionTokens): Promise<void> {
  const accountsRes = await fetch(`${baseUrl}/api/v1/accounts`, {
    headers: {
      'Content-Type': 'application/json',
      'X-SECURITY-TOKEN': tokens.securityToken,
      CST: tokens.cst,
    },
  });

  if (!accountsRes.ok) {
    const body = await accountsRes.text();
    throw new Error(`List accounts failed (${accountsRes.status}): ${body}`);
  }

  const accountsData = await accountsRes.json() as { accounts: Array<{ accountId: string; accountName: string; accountType: string; preferred: boolean }> };
  const accounts = accountsData.accounts || [];

  if (accounts.length === 0) {
    logger.warn('No sub-accounts found — you may need to activate a CFD account at capital.com');
    return;
  }

  // Prefer CFD account, then preferred, then first
  const cfdAccount = accounts.find((a) => a.accountType === 'CFD');
  const target = cfdAccount || accounts.find((a) => a.preferred) || accounts[0];

  logger.info(`Switching to account: ${target.accountName} (${target.accountId}, type: ${target.accountType})`);

  const switchRes = await fetch(`${baseUrl}/api/v1/session`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-SECURITY-TOKEN': tokens.securityToken,
      CST: tokens.cst,
    },
    body: JSON.stringify({ accountId: target.accountId }),
  });

  if (!switchRes.ok) {
    const body = await switchRes.text();
    // "not-different.accountId" means already on the right account — not an error
    if (body.includes('not-different.accountId')) {
      logger.info('Already on the correct account');
      return;
    }
    throw new Error(`Account switch failed (${switchRes.status}): ${body}`);
  }

  // Update tokens if new ones are returned
  const newCst = switchRes.headers.get('CST');
  const newToken = switchRes.headers.get('X-SECURITY-TOKEN');
  if (newCst) tokens.cst = newCst;
  if (newToken) tokens.securityToken = newToken;
}

export async function getSessionHeaders(): Promise<Record<string, string>> {
  const needsCreate = !session;
  const needsRefresh = session && Date.now() - session.lastUsed > SESSION_REFRESH_THRESHOLD_MS;

  if (needsCreate || needsRefresh) {
    if (needsRefresh) logger.debug('Session approaching expiry, refreshing...');
    // Deduplicate concurrent session creation: all callers await the same promise
    if (!sessionPending) {
      sessionPending = createSession().finally(() => { sessionPending = null; });
    }
    await sessionPending;
  }

  session!.lastUsed = Date.now();

  return {
    'Content-Type': 'application/json',
    'X-SECURITY-TOKEN': session!.securityToken,
    CST: session!.cst,
  };
}

export function clearSession(): void {
  session = null;
  consecutiveFailures = 0;
}
