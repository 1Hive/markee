// New Markee (board) creation is paused while Superfluid restricts SuperApp registration after
// its Dec 2026 security incident. Streaming boards can't register with the host until then, and
// For Sale boards are being retired (issue #98), so the create page shows a notice instead.
// Existing boards are unaffected. Set to false to bring the create wizard back.
export const NEW_MARKEES_PAUSED = true

export const SUPERFLUID_INCIDENT_URL =
  'https://forum.superfluid.org/t/security-council-incident-report-super-token-reserves-drained-on-optimism/1791'
