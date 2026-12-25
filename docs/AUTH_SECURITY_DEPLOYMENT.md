# Authentication security deployment

## Configuration

- **Local Next.js server:** Set `AUTH_BACKEND_URL` to the backend API base, for example `http://localhost:5000/api`, and set `OAUTH_EXCHANGE_SECRET` to a dedicated random value of at least 32 printable non-whitespace ASCII characters. Use separate local signing and provider credentials.
- **Vercel server runtime:** Set `AUTH_BACKEND_URL` to the Render HTTPS API base ending in `/api`. Set `OAUTH_EXCHANGE_SECRET` in server-only environment settings for each intended environment. Google and GitHub credentials, NextAuth URL and secret, and public application/API URLs retain their existing roles.
- **Render:** Set the same environment-specific `OAUTH_EXCHANGE_SECRET`. Keep the existing JWT secret, database, and origin settings. The exchange rejects missing or invalid secrets. Configure infrastructure logging to omit request headers, cookies, authentication bodies, and credential-bearing query strings.
- Keep the exchange secret out of `NEXT_PUBLIC_*` variables, version control, URLs, browser code, responses, and logs. Use separate secrets for preview and production. Hosted production exchange requires HTTPS. Development and [opted-in local production builds](CREDENTIAL_HANDOFF_DEPLOYMENT.md#local-production-build) can use loopback HTTP.

## Deployment order

1. Inventory legacy accounts and review the access impact before enabling enforcement. Existing unbound Google and GitHub accounts may lose OAuth access until an approved ownership-verification process has bound them. Their records and conversation data remain intact.
2. In a non-production environment, validate the index and providers using controlled accounts and deployment-like origins. Confirm the provider callback settings for that environment.
3. Provision the server-only values. Ensure MongoDB has the unique partial index `unique_oauth_provider_account` on `{ provider: 1, providerAccountId: 1 }` with partial filter `{ providerAccountId: { $type: "string" } }` before accepting new enrollments. Review existing index options and any conflicts. Preserve the existing unique email index. The application waits on Mongoose model initialization before creating new OAuth accounts. If automatic index creation is disabled, provision the index through the approved database deployment process.
4. Switch Render to the authenticated exchange before, or coordinated with, the Vercel caller deployment. The old callback is rejected by the secured backend, so a short OAuth interruption is expected if the deployments cannot be coordinated. Credentials login and registration remain available.
5. Test new Google and GitHub enrollment, repeat provider sign-in, credentials and password reset, and deleted-account rejection. Inspect logs using correlation and status metadata only.
6. If a rollback is needed, keep the authenticated backend route or disable the exchange until a compatible frontend is available. A rollback must never restore unauthenticated OAuth token issuance.

## Read-only legacy account inventory

Run from an approved read-only connection to the intended database. The aggregation returns counts, without email addresses, IDs, credentials, or other account information.

```javascript
db.users.aggregate([
  {
    $match: {
      provider: { $in: ["google", "github"] },
      $or: [
        { providerAccountId: { $exists: false } },
        { providerAccountId: null },
        { providerAccountId: "" }
      ]
    }
  },
  { $group: { _id: "$provider", unboundAccounts: { $sum: 1 } } },
  { $sort: { _id: 1 } }
])
db.users.getIndexes()
```

No legacy provider bindings are inferred from email or the stored provider label. A separate approval should define enrollment that requires proof of control of the specific existing ChatSpark account **and** a fresh verified provider sign-in. A proposed enrollment would bind the stable provider ID to the existing account in a single conditional write and enforce the unique index. For accounts that cannot prove existing ownership, use an independently verified support process or leave access closed. Do not replace or merge account records based on email, and keep any recovery audit free of credentials and provider tokens. No recovery mechanism is shipped here.

## Remaining credential exposure

Phase 2C.2 replaces the browser credential response and OAuth JWT redirect. See [credential handoff deployment](CREDENTIAL_HANDOFF_DEPLOYMENT.md) for the new configuration and release gates. A credential issued before this change can still authenticate for an existing account until it expires. If evidence warrants invalidating previously issued credentials, assess a coordinated signing-key rotation and its impact on all sessions in a separate incident or deployment decision. No production credentials were rotated by this change.

Application logs avoid authentication and message payloads. Historical browser and infrastructure URL logs may still contain JWTs from the former handoff. There is a brief concurrency boundary for operations already authenticated when deletion commits. The default Socket.IO adapter disconnects sockets on the current process. Multi-instance deployments need an adapter that propagates disconnects across instances.
