import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  copyFileSync,
  rmSync,
} from "fs";
import { join } from "path";
import { randomBytes, createHash, randomUUID } from "crypto";

export interface TokenPayload {
  access_token: string;
  token_type: string;
  refresh_token?: string;
  expiry?: string;
  expires_in?: number;
}

export interface StoredTokenFile {
  token: TokenPayload;
  auth_method: string;
}

export interface ProfileHealthCheck {
  status: "ok" | "ineligible" | "quota" | "error" | "unchecked";
  error: string | null;
  checkedAt: string | null;
}

export interface ProfileStatus {
  name: string;
  email: string | null;
  hasToken: boolean;
  isExpired: boolean;
  expiryDate: string | null;
  lastUpdated: string | null;
  quotaStatus: "ready" | "throttled" | "ineligible" | "error";
  throttledUntil: number | null;
  turnsCount: number;
  health: ProfileHealthCheck;
}

interface PendingAuth {
  profile: string;
  codeVerifier: string;
  createdAt: number;
}

// In-memory runtime tracking
const profileThrottleMap = new Map<string, number>();
const profileTurnsMap = new Map<string, number>();
const profileHealthMap = new Map<string, ProfileHealthCheck>();
const pendingAuthMap = new Map<string, PendingAuth>();

/**
 * Resolves Antigravity OAuth client credentials dynamically from environment
 * or directly from the installed agy binary.
 */
export function getAgyOAuthCredentials(): {
  clientId: string;
  clientSecret: string;
} {
  let envCid = process.env.GOOGLE_OAUTH_CLIENT_ID;
  let envSec = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (envCid && envSec) {
    return { clientId: envCid, clientSecret: envSec };
  }

  const agyBin = Bun.which("agy") || "/usr/local/bin/agy";
  if (existsSync(agyBin)) {
    try {
      const buf = readFileSync(agyBin);
      const str = buf.toString("binary");
      const cidMatch = str.match(
        /(1071006060591-[a-z0-9_]+\.apps\.googleusercontent\.com)/,
      );
      const secMatch = str.match(/(GOCSPX-[A-Za-z0-9_-]{28})/);
      if (cidMatch && !envCid) envCid = cidMatch[1];
      if (secMatch && !envSec) envSec = secMatch[1];
    } catch (e) {}
  }

  return {
    clientId: envCid || "",
    clientSecret: envSec || "",
  };
}

export const DEFAULT_REDIRECT_URI = "https://antigravity.google/oauth-callback";

// Google Scopes required by Antigravity CLI
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
  "https://www.googleapis.com/auth/aicode",
  "openid",
].join(" ");

function base64UrlEncode(buffer: Buffer): string {
  return buffer.toString("base64url");
}

function generateCodeVerifier(): string {
  return base64UrlEncode(randomBytes(32));
}

function generateCodeChallenge(verifier: string): string {
  const hash = createHash("sha256").update(verifier).digest();
  return base64UrlEncode(hash);
}

/**
 * Marks a profile as temporarily throttled (due to 429 / Resource Exhausted).
 * Default cooldown is 10 minutes.
 */
export function markProfileThrottled(
  name: string,
  durationMs: number = 10 * 60 * 1000,
) {
  const until = Date.now() + durationMs;
  profileThrottleMap.set(name, until);
  console.warn(
    `⚠️ Profile [${name}] marked as throttled until ${new Date(until).toLocaleTimeString()}`,
  );
}

/**
 * Checks if a profile is currently available (has token, not expired, not throttled, not ineligible).
 */
export function isProfileAvailable(profile: ProfileStatus): boolean {
  if (!profile.hasToken || profile.isExpired) return false;
  if (profile.quotaStatus === "ineligible" || profile.quotaStatus === "error") {
    return false;
  }
  const throttledUntil = profileThrottleMap.get(profile.name);
  if (throttledUntil && Date.now() < throttledUntil) {
    return false;
  }
  return true;
}

function readPersistedHealth(profilePath: string): ProfileHealthCheck | null {
  try {
    const file = join(profilePath, ".health.json");
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, "utf-8"));
    if (data && typeof data.status === "string") {
      return {
        status: data.status,
        error: data.error ?? null,
        checkedAt: data.checkedAt ?? null,
      };
    }
  } catch {}
  return null;
}

function setProfileHealth(
  dataDir: string,
  name: string,
  health: ProfileHealthCheck,
) {
  profileHealthMap.set(name, health);
  try {
    const profileDir = join(dataDir, "profiles", name);
    if (existsSync(profileDir)) {
      writeFileSync(
        join(profileDir, ".health.json"),
        JSON.stringify(health, null, 2),
      );
    }
  } catch {}
}

/**
 * Records a runtime health failure (e.g. eligibility error) for a profile so failover skips it
 * immediately and persistently across runner restarts.
 */
export function markProfileUnhealthy(
  dataDir: string,
  name: string,
  status: "ineligible" | "error",
  error: string,
) {
  setProfileHealth(dataDir, name, {
    status,
    error,
    checkedAt: new Date().toISOString(),
  });
}

/**
 * Runs a live check against Antigravity CLI (`agy`) for a stored profile to verify
 * the Google account is authenticated, eligible, and has available quota.
 */
export async function checkProfileHealth(
  dataDir: string,
  name: string,
): Promise<ProfileHealthCheck> {
  const checkedAt = new Date().toISOString();
  const profileDir = join(dataDir, "profiles", name);
  const tokenPath = findTokenFile(profileDir);

  if (!tokenPath) {
    const res: ProfileHealthCheck = {
      status: "error",
      error: "Aucun jeton OAuth enregistré pour ce profil.",
      checkedAt,
    };
    setProfileHealth(dataDir, name, res);
    return res;
  }

  const agyBin = Bun.which("agy") || "/usr/local/bin/agy";
  if (!existsSync(agyBin)) {
    const res: ProfileHealthCheck = {
      status: "error",
      error: "Binaire Antigravity CLI (agy) introuvable sur le runner.",
      checkedAt,
    };
    setProfileHealth(dataDir, name, res);
    return res;
  }

  try {
    const proc = Bun.spawn(
      [
        agyBin,
        "-p",
        "Reply with ONLY the word OK",
        "--output-format",
        "stream-json",
        "--dangerously-skip-permissions",
      ],
      {
        cwd: "/tmp",
        env: {
          ...process.env,
          HOME: profileDir,
          XDG_CONFIG_HOME: profileDir,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );

    const timeoutHandle = setTimeout(() => {
      try {
        proc.kill(9);
      } catch {}
    }, 25000);

    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    clearTimeout(timeoutHandle);
    await proc.exited;

    const combined = `${stdout}\n${stderr}`;

    // Parse final JSON result event if available
    let resultStatus: string | null = null;
    let resultError: string | null = null;
    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed.event === "result" && parsed.result) {
          resultStatus = parsed.result.status || null;
          resultError = parsed.result.error || null;
        }
      } catch {}
    }

    if (resultStatus === "SUCCESS") {
      profileThrottleMap.delete(name);
      const ok: ProfileHealthCheck = { status: "ok", error: null, checkedAt };
      setProfileHealth(dataDir, name, ok);
      return ok;
    }

    const errText = resultError || combined.trim();
    if (/eligibility check failed|not eligible/i.test(errText)) {
      const ineligible: ProfileHealthCheck = {
        status: "ineligible",
        error: "Compte non éligible à Antigravity / Google AI.",
        checkedAt,
      };
      setProfileHealth(dataDir, name, ineligible);
      return ineligible;
    }

    if (/429|resource_exhausted|quota|rate limit/i.test(errText)) {
      markProfileThrottled(name);
      const quota: ProfileHealthCheck = {
        status: "quota",
        error: "Quota Google atteint (429 / cooldown actif).",
        checkedAt,
      };
      setProfileHealth(dataDir, name, quota);
      return quota;
    }

    if (/unauthenticated|invalid_grant|unauthorized|token|login|sign in/i.test(errText)) {
      const authErr: ProfileHealthCheck = {
        status: "error",
        error: "Session Google expirée ou révoquée — reconnexion requise.",
        checkedAt,
      };
      setProfileHealth(dataDir, name, authErr);
      return authErr;
    }

    const firstLine =
      errText
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !l.startsWith("{")) ||
      "Échec de la vérification du compte.";
    const generic: ProfileHealthCheck = {
      status: "error",
      error: firstLine.slice(0, 180),
      checkedAt,
    };
    setProfileHealth(dataDir, name, generic);
    return generic;
  } catch (err: any) {
    const failed: ProfileHealthCheck = {
      status: "error",
      error: err?.message || "Erreur lors du test du profil.",
      checkedAt,
    };
    setProfileHealth(dataDir, name, failed);
    return failed;
  }
}

/**
 * Verifies all stored profiles with tokens in parallel and returns updated statuses.
 */
export async function checkAllProfilesHealth(
  dataDir: string,
  targetProfile?: string,
): Promise<ProfileStatus[]> {
  const stored = listStoredProfiles(dataDir);
  const toCheck = targetProfile
    ? stored.filter((p) => p.name === targetProfile)
    : stored.filter((p) => p.hasToken);

  await Promise.all(toCheck.map((p) => checkProfileHealth(dataDir, p.name)));
  return listStoredProfiles(dataDir);
}

/**
 * Deletes a stored profile directory and clears all in-memory telemetry for it.
 */
export function deleteProfile(dataDir: string, name: string): boolean {
  const safeName = (name || "").trim();
  if (!safeName || !/^[a-zA-Z0-9_-]+$/.test(safeName)) {
    throw new Error("Nom de profil invalide.");
  }

  const profileDir = join(dataDir, "profiles", safeName);
  if (existsSync(profileDir)) {
    rmSync(profileDir, { recursive: true, force: true });
  }

  profileThrottleMap.delete(safeName);
  profileTurnsMap.delete(safeName);
  profileHealthMap.delete(safeName);
  pendingAuthMap.delete(safeName);
  return true;
}

/**
 * Increments cumulative turns processed on a profile.
 */
export function incrementProfileTurnCount(name: string) {
  const current = profileTurnsMap.get(name) || 0;
  profileTurnsMap.set(name, current + 1);
}

/**
 * Selects the next healthy profile in the pool, excluding any already tried or throttled.
 */
export function getNextHealthyProfile(
  dataDir: string,
  preferred?: string,
  exclude: string[] = [],
): string | null {
  const profiles = listStoredProfiles(dataDir);
  const excludeSet = new Set(exclude);

  // 1. Try preferred profile if available and not excluded
  if (preferred && !excludeSet.has(preferred)) {
    const match = profiles.find((p) => p.name === preferred);
    if (match && isProfileAvailable(match)) {
      return match.name;
    }
  }

  // 2. Prefer verified-OK available profiles first, then unchecked available profiles
  const available = profiles.filter(
    (p) => !excludeSet.has(p.name) && isProfileAvailable(p),
  );
  const verifiedOk = available.find((p) => p.health?.status === "ok");
  if (verifiedOk) return verifiedOk.name;
  if (available.length > 0) return available[0].name;

  return null;
}

/**
 * Generates an authorization URL with PKCE for Google login.
 */
export function generateAuthUrl(
  dataDir: string = "/data",
  profile: string = "primary",
  clientId?: string,
): string {
  const creds = getAgyOAuthCredentials();
  const effectiveClientId = clientId || creds.clientId;
  const codeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(codeVerifier);

  const pending: PendingAuth = {
    profile,
    codeVerifier,
    createdAt: Date.now(),
  };

  pendingAuthMap.set(profile, pending);

  // Also persist to disk for durability across worker/pod restarts
  try {
    const profileDir = join(dataDir, "profiles", profile);
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(
      join(profileDir, ".pending_auth.json"),
      JSON.stringify(pending),
    );
  } catch (e) {}

  const params = new URLSearchParams({
    access_type: "offline",
    client_id: effectiveClientId,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    prompt: "consent",
    redirect_uri: DEFAULT_REDIRECT_URI,
    response_type: "code",
    scope: GOOGLE_SCOPES,
    state: profile,
  });

  return `https://accounts.google.com/o/oauth2/auth?${params.toString()}`;
}

/**
 * Exchanges authorization code for access & refresh tokens with Google OAuth using stored PKCE verifier.
 */
export async function exchangeCodeForTokens(
  dataDir: string = "/data",
  code: string = "",
  profile: string = "primary",
  clientId?: string,
  clientSecret?: string,
): Promise<TokenPayload> {
  const creds = getAgyOAuthCredentials();
  const effectiveClientId = clientId || creds.clientId;
  const effectiveClientSecret = clientSecret || creds.clientSecret;

  let codeVerifier: string | undefined =
    pendingAuthMap.get(profile)?.codeVerifier;

  // If not in memory, try reading from disk
  if (!codeVerifier) {
    try {
      const pendingFile = join(
        dataDir,
        "profiles",
        profile,
        ".pending_auth.json",
      );
      if (existsSync(pendingFile)) {
        const saved = JSON.parse(readFileSync(pendingFile, "utf-8"));
        codeVerifier = saved.codeVerifier;
      }
    } catch (e) {}
  }

  const bodyParams: Record<string, string> = {
    client_id: effectiveClientId,
    client_secret: effectiveClientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: DEFAULT_REDIRECT_URI,
  };

  if (codeVerifier) {
    bodyParams.code_verifier = codeVerifier;
  }

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(bodyParams),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `Google OAuth token exchange failed (${res.status}): ${errText}`,
    );
  }

  const data = (await res.json()) as any;
  const expiry = data.expires_in
    ? new Date(Date.now() + data.expires_in * 1000).toISOString()
    : undefined;

  // Clean up pending auth once consumed
  pendingAuthMap.delete(profile);

  return {
    access_token: data.access_token,
    token_type: data.token_type || "Bearer",
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
    expiry,
  };
}

/**
 * Refreshes an expired access token using the stored refresh_token.
 */
export async function refreshAccessToken(
  refreshToken: string,
  clientId?: string,
  clientSecret?: string,
): Promise<TokenPayload> {
  const creds = getAgyOAuthCredentials();
  const effectiveClientId = clientId || creds.clientId;
  const effectiveClientSecret = clientSecret || creds.clientSecret;

  const bodyParams: Record<string, string> = {
    client_id: effectiveClientId,
    client_secret: effectiveClientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  };

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(bodyParams),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `Google OAuth token refresh failed (${res.status}): ${errText}`,
    );
  }

  const data = (await res.json()) as any;
  const expiry = data.expires_in
    ? new Date(Date.now() + data.expires_in * 1000).toISOString()
    : undefined;

  return {
    access_token: data.access_token,
    token_type: data.token_type || "Bearer",
    refresh_token: data.refresh_token || refreshToken,
    expires_in: data.expires_in,
    expiry,
  };
}

/**
 * Attempts to fetch the Google account email using the active access token.
 */
export async function fetchUserEmail(
  accessToken: string,
): Promise<string | null> {
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const data = (await res.json()) as any;
      return data.email || null;
    }
  } catch (err) {
    // Non-fatal
  }
  return null;
}

/**
 * Finds the token file in a profile directory.
 */
function findTokenFile(profilePath: string): string | null {
  const candidates = [
    join(profilePath, ".gemini", "antigravity-cli", "antigravity-oauth-token"),
    join(
      profilePath,
      ".gemini",
      "antigravity-cli",
      "jetski-standalone-oauth-token",
    ),
    join(profilePath, ".gemini", "jetski-standalone-oauth-token"),
    join(profilePath, ".gemini", "antigravity-oauth-token"),
    join(profilePath, "antigravity-oauth-token"),
    join(profilePath, "jetski-standalone-oauth-token"),
  ];

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

/**
 * Finds the accounts JSON file in a profile directory.
 */
function findAccountsFile(profilePath: string): string | null {
  const candidates = [
    join(profilePath, ".gemini", "google_accounts.json"),
    join(profilePath, ".gemini", "antigravity-cli", "google_accounts.json"),
    join(profilePath, "google_accounts.json"),
  ];

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

/**
 * Lists all profiles stored under baseDir/profiles/.
 */
export function listStoredProfiles(dataDir: string): ProfileStatus[] {
  const profilesDir = join(dataDir, "profiles");
  if (!existsSync(profilesDir)) {
    return [];
  }

  const entries = readdirSync(profilesDir, { withFileTypes: true });
  const result: ProfileStatus[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    const profilePath = join(profilesDir, name);
    const tokenPath = findTokenFile(profilePath);
    const accountsPath = findAccountsFile(profilePath);

    let hasToken = false;
    let isExpired = false;
    let expiryDate: string | null = null;
    let email: string | null = null;
    let lastUpdated: string | null = null;

    if (tokenPath) {
      try {
        const raw = JSON.parse(readFileSync(tokenPath, "utf-8"));
        const token = raw.token || raw;
        if (token && (token.access_token || token.refresh_token)) {
          hasToken = true;
          expiryDate = token.expiry || null;
          // If a refresh token is present, Google OAuth tokens can be refreshed automatically by agy!
          // Only mark as expired if there is NO refresh token AND the access token has expired.
          const hasRefreshToken = Boolean(token.refresh_token);
          if (expiryDate && !hasRefreshToken) {
            isExpired = new Date(expiryDate).getTime() <= Date.now();
          } else {
            isExpired = false;
          }
        }
      } catch (e) {
        // Corrupt token file
      }
    }

    if (accountsPath) {
      try {
        const acc = JSON.parse(readFileSync(accountsPath, "utf-8"));
        email = acc.active || (acc.old && acc.old[0]) || null;
      } catch (e) {}
    }

    // Quota, cooldown & live health status (persisted across runner restarts)
    const throttledUntil = profileThrottleMap.get(name) || null;
    const isCurrentlyThrottled =
      throttledUntil !== null && Date.now() < throttledUntil;
    let health = profileHealthMap.get(name);
    if (!health) {
      const persisted = readPersistedHealth(profilePath);
      if (persisted) {
        health = persisted;
        profileHealthMap.set(name, persisted);
      } else {
        health = {
          status: "unchecked",
          error: null,
          checkedAt: null,
        };
      }
    }
    let quotaStatus: "ready" | "throttled" | "ineligible" | "error" = "ready";
    if (health.status === "ineligible") {
      quotaStatus = "ineligible";
    } else if (health.status === "error") {
      quotaStatus = "error";
    } else if (isCurrentlyThrottled || health.status === "quota") {
      quotaStatus = "throttled";
    }
    const turnsCount = profileTurnsMap.get(name) || 0;

    result.push({
      name,
      email,
      hasToken,
      isExpired,
      expiryDate,
      lastUpdated,
      quotaStatus,
      throttledUntil: isCurrentlyThrottled ? throttledUntil : null,
      turnsCount,
      health,
    });
  }

  // Sort profiles so 'primary' is always first, then alphabetical
  result.sort((a, b) => {
    if (a.name === "primary") return -1;
    if (b.name === "primary") return 1;
    return a.name.localeCompare(b.name);
  });

  return result;
}

/**
 * Creates an empty profile directory slot for dynamic expansion.
 */
export function createEmptyProfile(dataDir: string, name: string): string {
  const profileDir = join(dataDir, "profiles", name);
  mkdirSync(join(profileDir, ".gemini", "antigravity-cli"), {
    recursive: true,
  });
  return profileDir;
}

/**
 * Saves or updates profile token files in dataDir/profiles/<name>/.
 * Writes both antigravity-oauth-token and jetski-standalone-oauth-token for cross-compatibility.
 */
export function saveProfile(
  dataDir: string,
  name: string,
  tokenPayload: TokenPayload,
  accountEmail?: string | null,
): string {
  const profileDir = join(dataDir, "profiles", name);
  const geminiDir = join(profileDir, ".gemini");
  const cliDir = join(geminiDir, "antigravity-cli");

  mkdirSync(profileDir, { recursive: true });
  mkdirSync(geminiDir, { recursive: true });
  mkdirSync(cliDir, { recursive: true });

  const tokenContent: StoredTokenFile = {
    token: {
      access_token: tokenPayload.access_token,
      token_type: tokenPayload.token_type || "Bearer",
      refresh_token: tokenPayload.refresh_token,
      expiry: tokenPayload.expiry,
    },
    auth_method: "consumer",
  };

  const serializedToken = JSON.stringify(tokenContent, null, 2);

  // Write token in all locations agy might inspect
  const tokenLocations = [
    join(cliDir, "antigravity-oauth-token"),
    join(cliDir, "jetski-standalone-oauth-token"),
    join(geminiDir, "antigravity-oauth-token"),
    join(geminiDir, "jetski-standalone-oauth-token"),
    join(profileDir, "antigravity-oauth-token"),
    join(profileDir, "jetski-standalone-oauth-token"),
  ];

  for (const loc of tokenLocations) {
    writeFileSync(loc, serializedToken, { mode: 0o600 });
  }

  const email = accountEmail || "unknown@google.com";
  const accountsContent = JSON.stringify(
    { active: email, old: [email] },
    null,
    2,
  );

  writeFileSync(join(geminiDir, "google_accounts.json"), accountsContent);
  writeFileSync(join(cliDir, "google_accounts.json"), accountsContent);
  writeFileSync(join(profileDir, "google_accounts.json"), accountsContent);

  const settingsContent = JSON.stringify(
    {
      ide: { enabled: true, hasSeenNudge: true },
      security: { auth: { selectedType: "gateway" } },
      general: { previewFeatures: true },
    },
    null,
    2,
  );

  writeFileSync(join(geminiDir, "settings.json"), settingsContent);
  writeFileSync(join(cliDir, "settings.json"), settingsContent);
  writeFileSync(join(profileDir, "settings.json"), settingsContent);

  const installId = randomUUID();
  writeFileSync(join(geminiDir, "installation_id"), installId);
  writeFileSync(join(cliDir, "installation_id"), installId);

  // Clear throttle and stale health check (memory + disk) upon fresh auth
  profileThrottleMap.delete(name);
  profileHealthMap.delete(name);
  try {
    const healthFile = join(profileDir, ".health.json");
    if (existsSync(healthFile)) {
      rmSync(healthFile, { force: true });
    }
  } catch {}

  return profileDir;
}

/**
 * Copies Google profile credentials into a tenant sandbox (~/.gemini)
 * so agy runs autonomously as the tenant.
 */
export function injectProfileIntoTenantSandbox(
  dataDir: string,
  profileName: string,
  tenantSlug: string,
): string {
  const profileDir = join(dataDir, "profiles", profileName);

  // Tenant sandbox directory acts as HOME for agy
  const tenantDir = join(dataDir, "tenants", tenantSlug);
  const sandboxGeminiDir = join(tenantDir, ".gemini-sandbox", ".gemini");
  const cliDir = join(sandboxGeminiDir, "antigravity-cli");
  mkdirSync(cliDir, { recursive: true });

  // Locate the profile's token file
  const tokenFile = findTokenFile(profileDir);
  if (tokenFile && existsSync(tokenFile)) {
    const tokenData = readFileSync(tokenFile);
    // Write into both antigravity-oauth-token and jetski-standalone-oauth-token
    writeFileSync(join(cliDir, "antigravity-oauth-token"), tokenData, {
      mode: 0o600,
    });
    writeFileSync(join(cliDir, "jetski-standalone-oauth-token"), tokenData, {
      mode: 0o600,
    });
    writeFileSync(
      join(sandboxGeminiDir, "antigravity-oauth-token"),
      tokenData,
      { mode: 0o600 },
    );
    writeFileSync(
      join(sandboxGeminiDir, "jetski-standalone-oauth-token"),
      tokenData,
      { mode: 0o600 },
    );
  }

  // Locate accounts file
  const accountsFile = findAccountsFile(profileDir);
  if (accountsFile && existsSync(accountsFile)) {
    const accData = readFileSync(accountsFile);
    writeFileSync(join(sandboxGeminiDir, "google_accounts.json"), accData);
    writeFileSync(join(cliDir, "google_accounts.json"), accData);
  }

  // Copy or generate settings
  const settingsCandidates = [
    join(profileDir, ".gemini", "antigravity-cli", "settings.json"),
    join(profileDir, ".gemini", "settings.json"),
    join(profileDir, "settings.json"),
  ];
  let settingsWritten = false;
  for (const s of settingsCandidates) {
    if (existsSync(s)) {
      const data = readFileSync(s);
      writeFileSync(join(cliDir, "settings.json"), data);
      writeFileSync(join(sandboxGeminiDir, "settings.json"), data);
      settingsWritten = true;
      break;
    }
  }

  if (!settingsWritten) {
    const defaultSettings = JSON.stringify(
      {
        ide: { enabled: true, hasSeenNudge: true },
        security: { auth: { selectedType: "gateway" } },
        general: { previewFeatures: true },
      },
      null,
      2,
    );
    writeFileSync(join(cliDir, "settings.json"), defaultSettings);
    writeFileSync(join(sandboxGeminiDir, "settings.json"), defaultSettings);
  }

  return join(tenantDir, ".gemini-sandbox");
}
