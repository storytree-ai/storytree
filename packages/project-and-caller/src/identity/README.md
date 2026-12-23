# Optional sign-in

Signing in to a Storytree account is optional: Storytree works without one. The command line signs in with WorkOS's device flow and the desktop app with WorkOS's Electron SDK, and each checks the access token itself. There is no Storytree identity server. Google, GitHub and Microsoft are the providers offered; the token check does not enforce which method minted a WorkOS session, so WorkOS must be configured to allow only those three. Checking a token locally does not establish immediate revocation.

## Public client and command handler

Clients import `@storytree/project-and-caller/identity/client` or `@storytree/project-and-caller/identity/command`. `@storytree/project-and-caller/identity/verbs` registers `storytree sign-in`, `storytree status` and `storytree sign-out`, which delegate to `identityCommand` when `STORYTREE_WORKOS_CLIENT_ID` is set and otherwise say sign-in is not configured.

```ts
import { identityCommand } from "@storytree/project-and-caller/identity/command";

const answer = await identityCommand("sign-in", {
  clientId, // public, configured for this environment
  directory, // identity-owned subdirectory beneath the user's private Storytree home
  out: text => process.stdout.write(text + "\n"),
  signal, // abort on the CLI's cancellation signal
});
process.stdout.write(answer + "\n");
```

The device flow shows the user code and verification URL, waits at least the server's interval, adds five seconds after `slow_down` per RFC 8628, and stops on denial, expiry or cancellation. It reports a user only after WorkOS's access token verifies against the client's published keys (RS256, audience `storytree-identity`, a `user_` subject equal to the exchange's user), and takes the email from that exchange only when it is verified. Errors suppress upstream text. Neither device codes nor tokens enter command output.

Status exchanges the saved refresh token, replaces it after rotation, and verifies the new access token the same way; keys that cannot be fetched keep the rotated session. Revoked sessions are discarded; transient failures do not claim a signed-in user and retain the latest rotated refresh token. Local sign-out deletes the saved session; it does not claim to revoke the browser's hosted WorkOS session. Opening a client makes no network request. A signed-out status makes none either. Installation, first run and Session management remain account-free.

`withSessionStore` serializes the complete command across processes. On Linux/macOS the directory must belong to the current user with no group/other permissions, and the session file is mode 0600. These platforms protect the file with permissions, not encryption. On Windows the payload uses CurrentUser DPAPI through PowerShell; there is no plaintext fallback. Only the refresh token and its WorkOS client are persisted. Access tokens stay in memory. The frame must place the directory under the user's trusted private home.

An interrupted process may leave `command-lock/pid`. Inspect that PID before removing its lock directory; never remove a live command's lock. Sign-in is bounded to the provider's expiry (at most one hour). A competing status/sign-out is refused while it is running, so a late sign-in cannot recreate a session after a successful sign-out.

## Feedback integration

The app-setup feedback surface accepts an optional `feedbackIdentity` bridge with `status`, `signIn` and `signOut`. It consults identity only on the feedback page. Adding an account is a separate explicit action which inserts the verified email and id into the ordinary editable message. Copy and the GitHub draft use exactly that message. Feedback continues to work without it.

## Desktop sign-in (`@storytree/project-and-caller/identity/desktop`)

The desktop's main process composes the official `@workos/authkit-electron` SDK (system-browser PKCE, protected storage, refresh) and hands its session manager to `callbackSession`, which completes the `storytree-auth://callback` deep link. `createFeedbackIdentity({ clientId, session })` answers the bridge. With no identity server, it checks the access token itself: RS256 against `https://api.workos.com/sso/jwks/<clientId>`, audience `storytree-identity` (set by the JWT template, as AuthKit supplies none by default), a `user_` subject, and the client if the token names one. The email is the one the same sign-in's code exchange returned to the SDK, used only when that user is the token's subject and WorkOS marks the email verified; so the JWT template needs no email claim. The id is therefore the WorkOS user id. A token or account that does not verify signs the desktop out; keys that cannot be fetched keep the session. Only `{id, email}` leaves the main process. A build offers sign-in only when it stamps `STORYTREE_WORKOS_CLIENT_ID`; no identity endpoint is needed.

Protocol references checked 2026-10-06: [WorkOS CLI Auth](https://workos.com/docs/authkit/cli-auth), [RFC 8628 polling and slow-down](https://www.rfc-editor.org/rfc/rfc8628.html#section-3.5), [official Electron SDK](https://github.com/workos/authkit-electron); checked 2026-10-03: [API token verification](https://workos.com/blog/verify-workos-access-tokens-in-your-own-api), [JWT templates](https://workos.com/docs/authkit/jwt-templates). The local tests do not substitute for a live social sign-in.
