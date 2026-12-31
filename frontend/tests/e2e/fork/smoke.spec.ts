import { test, expect } from '@playwright/test'
import { E2E_ACCOUNT } from './env'

// How the dashboard abbreviates the mock wallet's address.
const ACCOUNT_SHORT = `${E2E_ACCOUNT.slice(0, 6)}…${E2E_ACCOUNT.slice(-4)}`

test('dashboard opens connected to the mock wallet on the fork', async ({ page }) => {
  await page.goto('/account?section=buyer')
  await expect(page.getByRole('heading', { name: 'My Dashboard' })).toBeVisible()
  await expect(page.getByText(ACCOUNT_SHORT).first()).toBeVisible()
  // Your Balance reads /api/streaming/deposit-manager and /api/streaming/earnings (fork RPC + local
  // KV): its Withdraw button is enabled once the balance has loaded.
  const card = page.getByRole('region', { name: 'Your Balance' })
  await expect(card.getByRole('button', { name: 'Withdraw', exact: true })).toBeEnabled()
  await expect(card.getByText('Balance', { exact: true })).toBeVisible()
})
