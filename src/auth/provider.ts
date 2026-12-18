import type { Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidGrantError, InvalidScopeError, InvalidTargetError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Store, User } from "../store.js";
import type { AuthStore } from "./store.js";

export const SCOPE = "desktop";
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
const CODE_TTL_MS = 5 * 60_000;

/** What the consent page needs to finish an authorization. */
export interface PendingAuthorization {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  scopes: string[];
  codeChallenge: string;
  resource: string;
}

function sameResource(a: string, b: string): boolean {
  const n = (s: string) => {
    const u = new URL(s);
    u.hash = "";
    return u.href.replace(/\/$/, "");
  };
  return n(a) === n(b);
}

/**
 * OAuth 2.1 authorization server for the MCP endpoint, backed by SQLite.
 * - clients register dynamically (RFC 7591) or are found by id,
 * - codes are single-use, 5 minutes, PKCE S256 (checked by the SDK),
 * - access tokens last 1 hour; refresh tokens 30 days and rotate on every use;
 *   presenting a rotated refresh token again revokes the whole grant,
 * - every token is bound to the MCP resource URL (RFC 8707).
 * API tokens (kd_...) are still accepted at /mcp for CLIs and scripts.
 */
export class DeskOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: OAuthRegisteredClientsStore;

  constructor(
    private readonly store: Store,
    private readonly auth: AuthStore,
    private readonly resource: string, // e.g. https://desk.example.com/mcp
    private readonly authorizePagePath = "/auth/authorize",
  ) {
    this.clientsStore = {
      getClient: (id) => this.auth.getClient(id) as OAuthClientInformationFull | undefined,
      registerClient: (client) => {
        const full = client as OAuthClientInformationFull;
        this.auth.saveClient(full.client_id, full);
        return full;
      },
    };
  }

  private checkResource(resource: URL | string | undefined | null): string {
    if (!resource) return this.resource;
    const r = typeof resource === "string" ? resource : resource.href;
    if (!sameResource(r, this.resource)) throw new InvalidTargetError(`This server only issues tokens for ${this.resource}`);
    return this.resource;
  }

  private checkScopes(requested: string[] | undefined): string[] {
    const s = requested && requested.length ? requested : [SCOPE];
    const bad = s.filter((x) => x !== SCOPE);
    if (bad.length) throw new InvalidScopeError(`Unknown scope: ${bad.join(" ")}. The only scope is "${SCOPE}".`);
    return [SCOPE];
  }

  /** Parks the request and sends the browser to our sign-in + consent page. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const pending: PendingAuthorization = {
      clientId: client.client_id,
      clientName: client.client_name ?? client.client_id,
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: this.checkScopes(params.scopes),
      codeChallenge: params.codeChallenge,
      resource: this.checkResource(params.resource),
    };
    const id = this.auth.savePending(client.client_id, pending);
    res.redirect(302, `${this.authorizePagePath}?req=${encodeURIComponent(id)}`);
  }

  /** Called by the consent page once the person approves. Returns the URL to send the browser to. */
  approve(pendingId: string, user: User): string {
    const p = this.auth.getPending(pendingId);
    if (!p) throw new InvalidGrantError("This sign-in request expired. Start again from your app.");
    const req = p.data as PendingAuthorization;
    this.auth.deletePending(pendingId);
    const code = this.auth.issueCode({
      clientId: req.clientId,
      userId: user.id,
      challenge: req.codeChallenge,
      redirectUri: req.redirectUri,
      scopes: req.scopes,
      resource: req.resource,
      expiresAt: Date.now() + CODE_TTL_MS,
    });
    const url = new URL(req.redirectUri);
    url.searchParams.set("code", code);
    if (req.state !== undefined) url.searchParams.set("state", req.state);
    return url.href;
  }

  deny(pendingId: string): string | undefined {
    const p = this.auth.getPending(pendingId);
    if (!p) return undefined;
    const req = p.data as PendingAuthorization;
    this.auth.deletePending(pendingId);
    const url = new URL(req.redirectUri);
    url.searchParams.set("error", "access_denied");
    url.searchParams.set("error_description", "The person declined.");
    if (req.state !== undefined) url.searchParams.set("state", req.state);
    return url.href;
  }

  pending(pendingId: string): PendingAuthorization | undefined {
    return this.auth.getPending(pendingId)?.data as PendingAuthorization | undefined;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const rec = this.auth.peekCode(code);
    if (!rec || rec.clientId !== client.client_id) throw new InvalidGrantError("Invalid or expired authorization code");
    return rec.challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const rec = this.auth.takeCode(code);
    if (!rec || rec.clientId !== client.client_id) throw new InvalidGrantError("Invalid or expired authorization code");
    if (redirectUri !== undefined && redirectUri !== rec.redirectUri) throw new InvalidGrantError("redirect_uri does not match the authorization request");
    if (resource && rec.resource && !sameResource(resource.href, rec.resource)) throw new InvalidTargetError("resource does not match the authorization request");
    return this.issuePair({ grantId: this.auth.newGrantId(), clientId: rec.clientId, userId: rec.userId, scopes: rec.scopes, resource: rec.resource });
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const rec = this.auth.getToken(refreshToken);
    if (!rec || rec.kind !== "refresh" || rec.clientId !== client.client_id) throw new InvalidGrantError("Invalid refresh token");
    if (rec.usedAt !== null) {
      // a rotated token came back: someone else may hold it. End the grant.
      this.auth.revokeGrant(rec.grantId);
      throw new InvalidGrantError("Refresh token was already used; sign in again");
    }
    if (rec.expiresAt <= Date.now()) throw new InvalidGrantError("Refresh token expired; sign in again");
    if (resource && rec.resource && !sameResource(resource.href, rec.resource)) throw new InvalidTargetError("resource does not match the grant");
    if (scopes?.some((s) => !rec.scopes.includes(s))) throw new InvalidScopeError("Cannot widen scopes on refresh");
    if (!this.store.getUser(rec.userId)) throw new InvalidGrantError("Account no longer exists");
    this.auth.markRefreshUsed(refreshToken);
    return this.issuePair({ grantId: rec.grantId, clientId: rec.clientId, userId: rec.userId, scopes: scopes?.length ? scopes : rec.scopes, resource: rec.resource });
  }

  private issuePair(g: { grantId: string; clientId: string; userId: string; scopes: string[]; resource: string | null }): OAuthTokens {
    const access = this.auth.issueToken("access", g, ACCESS_TTL_MS);
    const refresh = this.auth.issueToken("refresh", g, REFRESH_TTL_MS);
    return {
      access_token: access.token,
      token_type: "Bearer",
      expires_in: Math.floor(ACCESS_TTL_MS / 1000),
      refresh_token: refresh.token,
      scope: g.scopes.join(" "),
    };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    if (token.startsWith("kd_")) {
      const user = this.store.userForToken(token);
      if (!user) throw new InvalidTokenError("Invalid API token");
      // API tokens do not expire; the bearer middleware wants a time, so report one hour ahead
      return { token, clientId: "api-token", scopes: [SCOPE], expiresAt: Math.floor(Date.now() / 1000) + 3600, resource: new URL(this.resource), extra: { userId: user.id } };
    }
    const rec = this.auth.getToken(token);
    if (!rec || rec.kind !== "access") throw new InvalidTokenError("Invalid access token");
    if (rec.expiresAt <= Date.now()) throw new InvalidTokenError("Access token expired");
    return {
      token,
      clientId: rec.clientId,
      scopes: rec.scopes,
      expiresAt: Math.floor(rec.expiresAt / 1000),
      resource: rec.resource ? new URL(rec.resource) : undefined,
      extra: { userId: rec.userId },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const rec = this.auth.getToken(request.token);
    if (rec && rec.clientId === client.client_id) this.auth.revokeGrant(rec.grantId);
  }
}
