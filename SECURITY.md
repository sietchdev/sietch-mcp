# Security

Sietch gives an AI agent a real browser and, if you allow it, a shell on your computer. We take reports seriously.

## Reporting a problem

Please **do not open a public issue** for a security problem. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository.

Include what you found, how to reproduce it, and what an attacker could do with it. We aim to reply within 3 days.

## What is in scope

- Reaching a Sietch engine from another machine or from a web page (it should answer on localhost only).
- Signing in without the one-time key, or reusing a key.
- Using an API token after it was revoked, or reading another token.
- An agent acting while a person holds control, or one-time codes reaching the audit trail.
- Escaping the desktop's home folder through the file tools.

`--allow-shell` runs commands on your computer by design; that alone is not a vulnerability.
