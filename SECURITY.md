# Security

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Use GitHub's private reporting: the
**Security** tab of this repository, then **Report a vulnerability**.

Say what you found, how to reproduce it and what an attacker gains. Never include an Apple ID
password, `account.json`, a pairing file (`rp-pairing.plist`), a `.env` file, a VPN profile or a
notification topic in a report. There is no fixed deadline for an answer.

## What is in scope

The signing engine, AltKeeper, is a separate open source program. These belong here:

- The Sidewake portal (`team-apps/`): sign-in and roles, access to another person's device or files,
  CSRF, injection, file uploads, secrets in logs or backups.
- Link imports: the server downloads a file from an address an administrator gives. Reaching a
  private address this way, without `SIDEWAKE_ALLOW_PRIVATE_LINKS=1`, is in scope.
- Sidewake Connector, the Windows app (`team-apps/connector/`): the code from the portal, the
  connection to the portal and the pairing file.
- The VPN agent.
- What Sidewake adds to the engine (`engine/additions/`): the portal API, Apple account details and the
  encryption of stored secrets.
- How the engine is downloaded, checked, built and started.
- Secrets ending up in a log, in a Docker image or in a file with loose permissions.

A problem in AltKeeper's own code belongs to that project. If you are not sure, report it here.

## Known and documented

- The engine listens on this computer only and needs a PIN. Never expose port 8787.
- Signing and installing rely on private Apple APIs, which Apple can change.

## Supported versions

Only the latest version gets fixes.
