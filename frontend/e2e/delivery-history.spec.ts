import { ACCOUNTS, expect, test } from './fixtures'

const profile = (farmer: string = ACCOUNTS.farmer) => `/farmer/${farmer}/profile`

test('anyone can read a farmer\'s record without a wallet', async ({ openAs, api }) => {
  api.seed({ amount: '100', status: 'Released' }) // #1
  api.seed({ amount: '50.5', status: 'Refunded' }) // #2
  const disputed = api.seed({ amount: '200', status: 'Resolved' }) // #3
  api.splits.set(disputed.id, '75')
  api.seed({ amount: '30', status: 'Accepted' }) // #4
  api.seed({ amount: '999', farmer: ACCOUNTS.stranger, status: 'Released' }) // #5: another farmer's

  const page = await openAs('buyer', profile(), { installed: false })
  await expect(page.getByRole('heading', { name: 'Delivery history' })).toBeVisible()

  const stat = (label: string) => page.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd')
  await expect(stat('Paid out so far')).toHaveText('175.00 USDC') // 100 released + 75 of the dispute, none of the refund
  await expect(stat('Orders')).toHaveText('4')
  await expect(stat('Delivered and paid')).toHaveText('1')
  await expect(stat('Settled disputes')).toHaveText('1')
  await expect(stat('Refunded')).toHaveText('1')
  await expect(stat('In progress')).toHaveText('1')

  const rows = page.getByRole('region', { name: /Orders/ }).getByRole('listitem')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(0)).toContainText('Order #4')
  await expect(rows.nth(0)).toContainText('In progress')
  await expect(rows.nth(1)).toContainText('Paid 75.00 USDC')
  await expect(rows.nth(2)).toContainText('Refunded to the buyer')
  await expect(rows.nth(3)).toContainText('Paid 100.00 USDC')
  await expect(page.getByText('Order #5')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /View on Stellar Expert/ })).toHaveAttribute(
    'href',
    `https://stellar.expert/explorer/testnet/account/${ACCOUNTS.farmer}`,
  )
})

test('each order links to its own page', async ({ openAs, api }) => {
  api.seed({ status: 'Released' })
  const page = await openAs('buyer', profile(), { installed: false })
  await page.getByRole('link', { name: /Order #1/ }).click()
  await expect(page).toHaveURL(/\/order\/1$/)
})

test('a settled dispute whose split is not recorded is not guessed at', async ({ openAs, api }) => {
  api.seed({ amount: '100', status: 'Released' })
  api.seed({ amount: '400', status: 'Resolved' }) // no split recorded
  const page = await openAs('buyer', profile(), { installed: false })
  await expect(page.locator('dt', { hasText: 'Paid out so far' }).locator('xpath=following-sibling::dd')).toHaveText('100.00 USDC')
  await expect(page.getByText('One settled dispute is not counted in the total')).toBeVisible()
  await expect(page.getByText('Settled by dispute (split not recorded)')).toBeVisible()
})

test('a farmer with no orders gets a clear empty state', async ({ openAs }) => {
  const page = await openAs('buyer', profile(), { installed: false })
  await expect(page.getByText('No order has been placed with this farmer.')).toBeVisible()
})

test('it says "loading" while the server is still reading the chain, then shows the record', async ({ openAs, api }) => {
  api.seed({ status: 'Released' })
  api.historySynced = false
  const page = await openAs('buyer', profile(), { installed: false })
  await expect(page.getByText('No order has been placed')).toHaveCount(0)
  await expect(page.getByText('Loading the delivery history…')).toBeVisible()
  api.historySynced = true
  await expect(page.getByRole('link', { name: /Order #1/ })).toBeVisible({ timeout: 10_000 })
})

test('an address that is not an account is reported, not shown as an empty record', async ({ openAs }) => {
  const page = await openAs('buyer', '/farmer/someone/profile', { installed: false })
  await expect(page.getByRole('alert')).toContainText('Enter a valid Stellar account address')
  await expect(page.getByText('No order has been placed')).toHaveCount(0)
})

test('a failed load can be tried again', async ({ openAs, api }) => {
  api.seed({ status: 'Released' })
  api.historyFailure = { status: 503, code: 'INDEX_UNAVAILABLE' }
  const page = await openAs('buyer', profile(), { installed: false })
  await expect(page.getByRole('alert')).toContainText("The list of orders isn't available right now")
  api.historyFailure = null
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('link', { name: /Order #1/ })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a farmer finds the link to their own record on their dashboard', async ({ openAs }) => {
  const page = await openAs('farmer', '/farmer/dashboard')
  await page.getByRole('link', { name: 'Your delivery history' }).click()
  await expect(page).toHaveURL(new RegExp(`/farmer/${ACCOUNTS.farmer}/profile$`))
  await expect(page.getByRole('heading', { name: 'Delivery history' })).toBeVisible()
})

test('a buyer does not get that link on their dashboard', async ({ openAs }) => {
  const page = await openAs('buyer', '/buyer/dashboard')
  await expect(page.getByRole('heading', { name: 'Buyer dashboard' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Your delivery history' })).toHaveCount(0)
})

test('a buyer sees the farmer\'s record while creating an order', async ({ openAs, api }) => {
  api.seed({ status: 'Released' })
  api.seed({ status: 'Released' })
  api.seed({ status: 'Resolved' })
  api.seed({ status: 'Accepted' })
  const page = await openAs('buyer', '/order/create')
  await page.getByLabel("Farmer's address").fill(ACCOUNTS.farmer)
  await expect(page.getByText('2 delivered and paid, 1 settled dispute, 1 in progress (of 4 orders).')).toBeVisible()
  await page.getByRole('link', { name: 'See their delivery history' }).click()
  await expect(page).toHaveURL(new RegExp(`/farmer/${ACCOUNTS.farmer}/profile$`))
})

test('a farmer nobody has ordered from yet is said to be new, and a failed lookup stays silent', async ({ openAs, api }) => {
  const page = await openAs('buyer', '/order/create')
  await page.getByLabel("Farmer's address").fill(ACCOUNTS.stranger)
  await expect(page.getByText('No orders have been placed with this farmer yet.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'See their delivery history' })).toHaveCount(0)

  api.historyFailure = { status: 503, code: 'INDEX_UNAVAILABLE' }
  await page.getByLabel("Farmer's address").fill(ACCOUNTS.farmer)
  await expect(page.locator('#farmer-note')).toBeEmpty()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('while the server is still loading, no record is claimed for the farmer', async ({ openAs, api }) => {
  api.historySynced = false
  const page = await openAs('buyer', '/order/create')
  await page.getByLabel("Farmer's address").fill(ACCOUNTS.farmer)
  await expect.poll(() => api.historyCalls).toBeGreaterThan(0)
  await expect(page.locator('#farmer-note')).toBeEmpty()
})
