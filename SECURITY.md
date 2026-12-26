# Security Policy

## Supported versions

Security fixes are made on the latest version of the main branch. Please test against the current code before reporting a problem that may already be fixed.

## Reporting a vulnerability

Do not open a public issue with exploit details, credentials, private stream URLs, or personal data. Use GitHub private vulnerability reporting for this repository if it is available. If it is not available, contact the maintainer privately and ask for a secure reporting route without including the sensitive details in the first message.

A useful report includes:

- the affected component, such as the Worker, local addon, Nuvio plugin, or prober;
- the version or commit tested;
- clear reproduction steps using fictional or redacted data;
- the impact you observed;
- any suggested fix or mitigation.

## Secrets and deployment data

Never commit Cloudflare API tokens, account identifiers that should stay private, cookies, authorisation headers, or private upstream URLs. Rotate a credential immediately if it has been exposed, then remove it from the repository history where practical.

## Disclosure

Please allow time for the maintainer to confirm the report and prepare a fix before sharing details publicly.
