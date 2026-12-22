# Authorization
Permissions are persisted as role links. The bootstrap Super Admin has wildcard permission. Customer routes enforce record ownership. Admin handlers check permission strings independently on every request. Staff TOTP is checked during login whenever a role grants permissions. Super Admin APIs create and modify granular roles, create staff with a provisioned TOTP secret, and update staff status or role while revoking sessions. Reserved customer and wildcard administrator roles are protected from ordinary role changes.

