# Security

SquillPad does not guarantee active security maintenance. It is a personal, intermittently
developed project; security reports may not receive an immediate response, and a fix or security
release is not guaranteed.

## Reporting a vulnerability

Please disclose vulnerabilities privately rather than opening a public issue when they involve
credentials, private notebook data, authentication, or remote access. Use GitHub's private
vulnerability reporting or Security Advisories for this repository if that feature is enabled.
Otherwise, contact the repository owner privately through the account hosting the repository.

Include the affected version or commit, impact, reproduction details, and any suggested mitigation.
Do not include passwords, access tokens, private notebook content, or other secrets in the report.
There is no response-time or remediation SLA.

## Security assumptions and limitations

- New projects allow LAN hosting by default. With LAN hosting off, or with no project open, the
  host binds only to loopback. Changes to LAN hosting take effect on restart. When LAN hosting is
  available, the project's sharing default controls whether remote access starts enabled.
- Each host process generates separate local administrative and LAN invitation credentials.
  LAN URLs and QR codes allow profile registration, followed by ordinary profile sessions; they
  grant no administrative authority. Administrative controls require the host token and a loopback
  connection. Treat invitation links as credentials and keep them within the trusted network.
  The built-in server uses unencrypted HTTP; it does not provide TLS for notebook traffic or password login. Do not port-forward it to the public internet.
- So the project manager's Network hosts list can identify hosts, `GET /api/host/hello` answers
  without credentials while LAN sharing is on. It reveals the project name, the host computer's
  name, and whether profile passwords are required, but no notebook content or credentials. While
  sharing is off, remote requests are refused and local ones get a not-found response. The project
  manager only probes IPv4 private, link-local, or loopback addresses, checked after DNS
  resolution, and saves its list beside the local launchers in `launchers/network-hosts.json`.
- New projects have profile passwords off by default. Existing notebooks with no saved password
  setting require passwords. Only the local host can change the requirement, including through project
  settings imports. When passwords are off, anyone who can reach the project can create a profile
  or sign in as an existing profile. When passwords are turned back on, passwordless sessions are
  revoked and profiles without a password need a current invitation or host link to set one.
- Profile passwords are stored as salted scrypt hashes, while credentials and sessions are kept in
  the ignored `.squillpad-runtime/` directory. Non-secret profile preferences may be stored in
  `profiles/<username>.json` and can be included in GitHub snapshots; do not put secrets there.
- Keep the notebook in a private local directory. On Windows, new files inherit the parent
  directory’s ACL. Check the Security tab for the notebook and any existing
  `.squillpad-runtime` directory before starting the host. Limit access to your account,
  system services and trusted administrators. SquillPad does not tighten Windows ACLs.
- For LAN use on native Windows, allow the selected TCP port only on a trusted Private network
  profile and restrict the firewall rule to the local network. With WSL 2, check the Windows and
  Hyper-V firewall configuration as well. Keep the project manager and notebook directories local.
- New usernames cannot start with a Windows device name such as `con`, `aux` or `lpt1`
  followed by a dot, or equal one. A POSIX host warns about existing affected accounts or
  profiles. Keep those notebooks on a POSIX host and preserve the original files together.
  Renaming a profile file alone breaks its association with the account.
- Logout, password reset, account removal, and session-limit eviction disconnect affected live
  collaboration sockets. Unrelated sessions remain connected.
- Browser offline state and connected clients may retain notebook data after a host is stopped or a
  profile is removed. Stopping the host does not revoke copies already downloaded to a device.
- GitHub synchronization is host-only. It relies on Git and an SSH key or agent configured by the
  host operator. SquillPad does not store GitHub tokens. GitHub synchronization transports snapshots
  between hosts. Live collaboration and project locking operate on individual hosts.
- The host includes request authentication, origin/path checks, and bounded payloads, but these are
  lightweight protections for self-hosting and trusted LAN use, not a public-internet or denial-of-
  service security boundary. Malicious local processes with filesystem access are outside the model.
