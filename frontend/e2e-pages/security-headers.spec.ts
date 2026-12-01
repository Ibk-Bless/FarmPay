import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// nginx sends these in the Docker deployment (CI's Docker job checks that it does). Here the
// production demo build runs under the same headers, read from the same file, so a change that
// the policy would block (an inline script, a font or API on another origin) fails a test
// instead of breaking the deployed app.
const headers = Object.fromEntries(
  [...readFileSync(new URL('../security-headers.conf', import.meta.url), 'utf8').matchAll(/^add_header (\S+) "([^"]*)" always;$/gm)].map(
    ([, name, value]) => [name.toLowerCase(), value],
  ),
)

test.beforeEach(async ({ page }) => {
  await page.route(
    (url) => url.pathname === '/FarmPay/',
    async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, headers: { ...response.headers(), ...headers } })
    },
  )
  await page.addInitScript(() => {
    const seen: string[] = []
    Object.assign(window, { cspViolations: seen })
    document.addEventListener('securitypolicyviolation', (event) => seen.push(`${event.violatedDirective}: ${event.blockedURI}`))
  })
})

const violations = () => (window as unknown as { cspViolations: string[] }).cspViolations

test('the policy forbids framing and anything from another origin', () => {
  expect(headers['content-security-policy']).toContain("default-src 'self'")
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
  expect(headers['content-security-policy']).not.toContain('unsafe-')
  expect(headers['x-frame-options']).toBe('DENY')
})

test('the app works under the content security policy', async ({ page }) => {
  const response = await page.goto('./')
  // Without this the test would pass just as well with no policy applied at all.
  expect(response?.headers()['content-security-policy']).toBe(headers['content-security-policy'])
  await expect(page.getByRole('heading', { name: /Guaranteed payment for farm deliveries/ })).toBeVisible()
  expect(await page.evaluate(violations)).toEqual([])

  for (const [hash, heading] of [
    ['#/orders', 'My orders'],
    ['#/order/create', 'Create an order'],
    ['#/farmer/1/profile', 'Delivery History'],
  ]) {
    await page.goto(`./${hash}`)
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
    expect(await page.evaluate(violations), hash).toEqual([])
  }

  await page.goto('./#/order/3')
  await page.getByLabel('View as').selectOption({ label: 'Farmer' })
  await page.getByRole('button', { name: 'Accept order' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'The farmer accepted' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(await page.evaluate(violations)).toEqual([])
})

test('a script injected into the page does not run', async ({ page }) => {
  await page.goto('./')
  await page.evaluate(() => {
    const script = document.createElement('script')
    script.textContent = 'window.injected = true'
    document.body.append(script)
  })
  await expect.poll(() => page.evaluate(violations)).not.toEqual([])
  expect(await page.evaluate(() => 'injected' in window)).toBe(false)
})
