// Switch for pausing new Markee (board) creation. It was paused Dec 2026 while Superfluid restricted
// SuperApp registration after its security incident (streaming boards couldn't register with the
// host); registration was restored on Base and creation resumed (issue #123). While paused,
// /create-a-markee shows a notice instead of the wizard, except for someone resuming a board they
// already deployed. Existing boards are unaffected either way.
//
// To pause again, set PAUSED_IN_PRODUCTION to true and review the notice text in CreationPaused
// (app/create-a-markee/page.tsx), which still describes the Superfluid incident. Before resuming,
// check that a factory registerApp call succeeds on Base, e.g. a cast call of createLeaderboard at
// the latest block.
const PAUSED_IN_PRODUCTION = false

// The fork e2e suite (NEXT_PUBLIC_E2E=1) forks a block from before Superfluid's host upgrade, where
// creation still works, so it always gets the wizard and keeps its creator tests.
export const NEW_MARKEES_PAUSED = PAUSED_IN_PRODUCTION && process.env.NEXT_PUBLIC_E2E !== '1'

export const SUPERFLUID_INCIDENT_URL =
  'https://forum.superfluid.org/t/security-council-incident-report-super-token-reserves-drained-on-optimism/1791'
