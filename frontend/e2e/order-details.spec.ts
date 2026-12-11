import type { Page } from '@playwright/test'
import { ACCOUNTS, expect, test } from './fixtures'

async function fillOrder(page: Page) {
  await page.getByLabel("Farmer's address").fill(ACCOUNTS.farmer)
  await page.getByLabel("Cooperative's address").fill(ACCOUNTS.coop)
  await page.getByLabel('Amount (USDC)').fill('300')
}
const create = (page: Page) => page.getByRole('button', { name: 'Lock funds and create order' }).click()

test('what the buyer says the order is for is shown on the order, to the farmer too', async ({ openAs, api }) => {
  const buyer = await openAs('buyer', '/order/create')
  await fillOrder(buyer)
  await buyer.getByLabel('Crop').fill('  maize ')
  await buyer.getByLabel('Quantity').fill('200')
  await buyer.getByLabel('Unit').fill('kg')
  await buyer.getByLabel('Notes').fill('Dried, in 50kg sacks')
  await create(buyer)

  await expect(buyer.getByRole('region', { name: 'What this order is for' })).toContainText('200 kg maize')
  expect(api.orders.get('1')?.details).toEqual({ crop: 'maize', quantity: '200', unit: 'kg', notes: 'Dried, in 50kg sacks' })
  // Sent with the build too, so the server can reject bad input before anything is signed.
  expect(api.built.at(-1)?.body.details).toEqual(api.orders.get('1')?.details)

  const farmer = await openAs('farmer', '/order/1')
  await expect(farmer.getByText('Dried, in 50kg sacks')).toBeVisible()
})

test('the fields are optional: an order without them sends and shows nothing', async ({ openAs, api }) => {
  const page = await openAs('buyer', '/order/create')
  await fillOrder(page)
  await create(page)
  await expect(page).toHaveURL(/\/order\/1$/)
  await expect(page.getByRole('heading', { name: '300.00 USDC' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'What this order is for' })).toHaveCount(0)
  expect(api.built.at(-1)?.body).not.toHaveProperty('details')
})

for (const [why, quantity, unit, message] of [
  ['a quantity that is not a number', 'lots', '', 'Enter the quantity as a positive number'],
  ['a quantity of zero', '0', 'kg', 'Enter the quantity as a positive number'],
  ['a unit with no quantity', '', 'kg', 'Enter a quantity to go with the unit.'],
]) {
  test(`${why} is caught before anything is signed`, async ({ openAs, api }) => {
    const page = await openAs('buyer', '/order/create')
    await fillOrder(page)
    await page.getByLabel('Quantity').fill(quantity)
    await page.getByLabel('Unit').fill(unit)
    await create(page)
    await expect(page.getByRole('alert')).toContainText(message)
    expect(api.built).toHaveLength(0)
  })
}

test('if the description cannot be saved, the buyer is told the order still went through', async ({ openAs, api }) => {
  api.detailsFail = true
  const page = await openAs('buyer', '/order/create')
  await fillOrder(page)
  await page.getByLabel('Crop').fill('maize')
  await create(page)
  await expect(page.getByRole('alert')).toContainText('the funds are locked, but its description could not be saved')
})

test('a description is shown as text, never as markup, and long words do not widen the page', async ({ openAs, api }) => {
  api.seed({ details: { crop: '<img src=x onerror="document.title=1">', notes: 'a'.repeat(500) } })
  const page = await openAs('farmer', '/order/1')
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(page.getByText('<img src=x')).toBeVisible()
  await expect(page.locator('img[src="x"]')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})
