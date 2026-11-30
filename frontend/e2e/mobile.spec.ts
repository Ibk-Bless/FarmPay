import type { Page } from '@playwright/test'
import { MAINNET, expect, test, type MockOrder } from './fixtures'

// Many farmers will use FarmPay on a phone. Nothing may scroll sideways, and the order actions
// must be easy to hit. 320px is the narrowest phone still in use; 375px is the common small one.

const WIDTHS = [320, 375]
const now = () => Math.floor(Date.now() / 1000)

/** Elements that stick out past the right edge of the screen, described well enough to find. */
const overflowing = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth
    const out = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((el) => !el.closest('.sr-only') && el.getBoundingClientRect().right > width + 0.5)
      .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}"`)
    if (document.documentElement.scrollWidth > width) out.push(`page scrolls to ${document.documentElement.scrollWidth}px`)
    return out.slice(0, 8)
  })

const screens: {
  name: string
  role: 'buyer' | 'farmer' | 'coop' | 'stranger'
  seed?: Partial<MockOrder>
  path?: string
  ready: string
  network?: string
}[] = [
  { name: 'create order', role: 'buyer', path: '/order/create', ready: 'Lock funds and create order' },
  { name: 'create order on the wrong network', role: 'buyer', path: '/order/create', ready: 'Switch Freighter to Testnet', network: MAINNET },
  { name: 'my orders', role: 'buyer', path: '/orders', seed: { amount: '123456789.1234567' }, ready: 'My orders' },
  { name: 'funded (buyer)', role: 'buyer', seed: {}, ready: 'Cancel and refund' },
  { name: 'funded (farmer)', role: 'farmer', seed: {}, ready: 'Accept order' },
  { name: 'delivered (buyer, dispute form)', role: 'buyer', seed: { status: 'Delivered', reviewDeadline: now() + 3600 }, ready: 'Confirm delivery and pay farmer' },
  { name: 'disputed (cooperative)', role: 'coop', seed: { status: 'Disputed', reviewDeadline: now() + 3600, disputeDeadline: now() + 86400 }, ready: 'Resolve dispute' },
  { name: 'dispute expired (stranger)', role: 'stranger', seed: { status: 'Disputed', reviewDeadline: now() - 9000, disputeDeadline: now() - 60 }, ready: 'Settle by default (even split)' },
  { name: 'a very large amount', role: 'buyer', seed: { amount: '123456789012.1234567' }, ready: 'Cancel and refund' },
]

for (const width of WIDTHS) {
  for (const screen of screens) {
    test(`${width}px: ${screen.name} fits the screen`, async ({ openAs, api }) => {
      const order = screen.seed ? api.seed(screen.seed) : undefined
      const page = await openAs(screen.role, screen.path ?? `/order/${order!.id}`, { network: screen.network })
      await page.setViewportSize({ width, height: 740 })
      await expect(page.getByText(screen.ready).first()).toBeVisible()
      expect(await overflowing(page)).toEqual([])
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${width}-${screen.name.replace(/\W+/g, '-')}.png`, fullPage: true })
    })
  }
}

test('on a phone the order actions are full width', async ({ openAs, api }) => {
  const { id } = api.seed({ status: 'Delivered', reviewDeadline: now() + 3600 })
  const page = await openAs('buyer', `/order/${id}`)
  await page.setViewportSize({ width: 375, height: 740 })
  const buttons = page.locator('main section button')
  await expect(buttons).toHaveCount(2)
  const available = await page.locator('main section').evaluate((el) => {
    const style = getComputedStyle(el)
    return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  })
  for (const button of await buttons.all()) expect((await button.boundingBox())!.width).toBeCloseTo(available, 0)
})

test('on a phone a buyer can start a new order from the header', async ({ openAs }) => {
  const page = await openAs('buyer', '/orders')
  await page.setViewportSize({ width: 320, height: 740 })
  await page.getByRole('navigation').getByRole('link', { name: 'New order' }).click()
  await expect(page).toHaveURL(/\/order\/create$/)
})
