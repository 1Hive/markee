// New Markee (board) creation is paused while Superfluid restricts SuperApp registration after
// its Dec 2026 security incident: streaming boards can't register with the host until it's lifted,
// and For Sale boards are being retired (issue #98). /create-a-markee shows a notice instead of the
// wizard, except for someone resuming a board they already deployed. Existing boards are unaffected.
//
// To turn creation back on, change PAUSED_IN_PRODUCTION to false. That one line restores the
// wizard everywhere; nothing else needs undoing. (Check first that a factory registerApp call
// succeeds on Base again, e.g. with a fork test at the latest block.)
const PAUSED_IN_PRODUCTION = true

// The fork e2e suite (NEXT_PUBLIC_E2E=1) forks a block from before Superfluid's host upgrade, where
// creation still works, so it always gets the wizard and keeps its creator tests.
export const NEW_MARKEES_PAUSED = PAUSED_IN_PRODUCTION && process.env.NEXT_PUBLIC_E2E !== '1'

export const SUPERFLUID_INCIDENT_URL =
  'https://forum.superfluid.org/t/security-council-incident-report-super-token-reserves-drained-on-optimism/1791'
