// M2 sign-in flow: a guest starts a table, asks for a sign-in link, opens
// it, and lands signed in with their guest history moved to the account.
// The server is started with E2E_TEST_OUTBOX=1 so the console mailer's
// outbox is readable at /api/test/outbox (never in production).

import { test, expect, type Page } from '@playwright/test';
import { pickSeven, readSignInLink, toBase } from './helpers';

const EMAIL = 'zeke@example.com';

/** Open a link the server must refuse, and return the error code it answered
 *  with. The page shows one message for both refusals, so only the answer
 *  says which check refused it. */
async function refusalOf(page: Page, link: string): Promise<string> {
  const [res] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/email/complete'),
    page.goto(link),
  ]);
  expect(res.status()).toBe(401);
  return ((await res.json()) as { error: string }).error;
}

test('a guest signs in by email link and keeps their table', async ({ page, baseURL }) => {
  // 1. Arrive as a guest and open a table against the AI, so there is
  //    something to carry over into the account.
  await page.goto('/');
  await page.getByRole('link', { name: /Fractured Fist/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Fractured Fist', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Play now' }).click();
  await pickSeven(page);
  await page.getByRole('button', { name: 'Start the game' }).click();
  await expect(page).toHaveURL(/\/table\//);
  await expect(page.getByText(/^Your move/)).toBeVisible({ timeout: 30_000 });
  const tablePath = new URL(page.url()).pathname;
  const tableId = tablePath.split('/').filter(Boolean).pop()!;

  // page.request shares the browser context's cookies; the bare `request`
  // fixture does not, and would see nobody.
  const meBefore = await (await page.request.get('/api/me')).json();
  expect(meBefore.user).toBeNull();
  expect(meBefore.guest).toBeTruthy();

  // 2. Ask for the link from the sign-in page, headed back to this table.
  await page.goto(`/signin?next=${encodeURIComponent(tablePath)}`);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByText(/Link sent to/)).toBeVisible();

  // 3. Open the link the console mailer "sent".
  const link = toBase(await readSignInLink(page.request, EMAIL), baseURL!);
  await page.goto(link);
  // The complete page posts the fragment token, then navigates to `next`.
  await expect(page).toHaveURL(new RegExp(`${tableId}$`), { timeout: 20_000 });

  // 4. Signed in, and the guest's seat moved to the user.
  const meAfter = await (await page.request.get('/api/me')).json();
  expect(meAfter.user).toBeTruthy();
  expect(meAfter.guest).toBeNull();
  const { tables } = await (await page.request.get('/api/my-tables')).json();
  expect(tables.some((t: { id: string }) => t.id === tableId)).toBeTruthy();

  // 5. The nav shows the account's profile link, not Sign in.
  await page.goto('/');
  const profileLink = page.locator('.topnav a[href="/profile"]');
  await expect(profileLink).toBeVisible();
  await expect(page.locator('.topnav').getByRole('link', { name: 'Sign in' })).toBeHidden();

  // 6. Sign out returns the nav to the signed-out state.
  await profileLink.click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('.topnav').getByRole('link', { name: 'Sign in' })).toBeVisible();
});

test('a used or bogus sign-in token is rejected with a plain message', async ({ page, baseURL }) => {
  await page.goto('/signin');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByText(/Link sent to/)).toBeVisible();
  const link = toBase(await readSignInLink(page.request, EMAIL), baseURL!);

  // The cookie that ties the link to this browser; signing in clears it.
  const asking = (await page.context().cookies()).filter((c) => c.name.endsWith('universe_signin'));
  expect(asking).toHaveLength(1);

  await page.goto(link);
  await expect(page).toHaveURL(/\/$|\/table\//, { timeout: 20_000 });

  // A signed-in browser is sent home, so sign out before reusing the link.
  await page.locator('.topnav a[href="/profile"]').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('.topnav').getByRole('link', { name: 'Sign in' })).toBeVisible();

  // Put the asking cookie back: without it the server refuses this as the
  // wrong browser, before it ever looks at the token.
  await page.context().addCookies(asking);

  // Reusing the same link fails: it was consumed on first use.
  expect(await refusalOf(page, link)).toBe('invalid_or_expired_token');
  await expect(page.getByText(/invalid or has expired/i)).toBeVisible();
  expect((await (await page.request.get('/api/me')).json()).user).toBeNull();

  // A made-up token fails the same way, with no oracle about validity.
  // Leave the page first: a change of fragment alone would not reload it.
  await page.goto('/');
  expect(await refusalOf(page, `${baseURL}/signin/complete#token=nonsense`)).toBe('invalid_or_expired_token');
  await expect(page.getByText(/invalid or has expired/i)).toBeVisible();
});

test('a link opened in a browser that did not ask for it is refused and changes nothing there', async ({ page, browser, baseURL }) => {
  // Someone asks for a link to their own address in their own browser...
  const email = 'asker@example.com';
  await page.goto('/signin');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByText(/Open it in this browser/)).toBeVisible();
  const link = toBase(await readSignInLink(page.request, email), baseURL!);

  // ...and the link is opened in another browser, which plays as a guest.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  // Make the guest before any page loads, so the app finds it and keeps it.
  // Left to the app, a dev server (staging's) asks for one twice, and the
  // second answer replaces the guest read here.
  expect((await otherPage.request.post('/api/guests', { data: {} })).ok()).toBeTruthy();
  await otherPage.goto('/');
  const guestBefore = (await (await otherPage.request.get('/api/me')).json()).guest;
  expect(guestBefore).toBeTruthy();
  expect(await refusalOf(otherPage, link)).toBe('sign_in_wrong_browser');
  await expect(otherPage.getByText(/only in the browser where you asked for it/i)).toBeVisible();
  // The token is gone from the address bar, and that browser is still the same guest.
  expect(new URL(otherPage.url()).hash).toBe('');
  const meOther = await (await otherPage.request.get('/api/me')).json();
  expect(meOther.user).toBeNull();
  expect(meOther.guest?.id).toBe(guestBefore.id);
  await other.close();

  // The refusal did not use the link up: the asking browser still signs in.
  await page.goto(link);
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
  expect((await (await page.request.get('/api/me')).json()).user).toBeTruthy();
});
