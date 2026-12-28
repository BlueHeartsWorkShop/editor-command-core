# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| `0.2.x` | Yes |
| `0.1.x` | Yes |
| `< 0.1` | No |

## Reporting a vulnerability

Please do not open a public issue. Use GitHub private vulnerability reporting:

<https://github.com/BlueHeartsWorkShop/editor-command-core/security/advisories/new>

Include the affected version, a minimal reproduction and the impact you observed.

## Scope

Examples of issues in scope:

- **Command handling:** a cancelled or superseded command still resolving as successful, or the concurrency limit being bypassed.
- **State integrity:** undo/redo or transaction rollback leaving state that does not match the recorded history, or `isDirty` reporting saved when it is not.
- **Shortcut focus safety:** bound shortcuts firing while the user types in an editable field, or a held tool not being released.

Out of scope: behavior of your own command callbacks and tool hooks (the library runs them as provided and is not a sandbox), and vulnerabilities only in development dependencies that do not affect the published package.
