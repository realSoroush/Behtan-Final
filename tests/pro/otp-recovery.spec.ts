import { expect, test } from '@playwright/test';

test('OTP recovers from a CAPTCHA script outage and throttles repeated SMS requests', async ({ page }) => {
  let scriptAttempts = 0;
  let smsAttempts = 0;
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', async route => {
    scriptAttempts++;
    if (scriptAttempts === 1) return route.abort('failed');
    return route.fulfill({
      contentType: 'application/javascript',
      body: `window.turnstile = {
        render(_element, options) { queueMicrotask(() => options.callback('synthetic-otp-challenge')); return 'widget'; },
        remove() {}
      };`,
    });
  });
  await page.route('https://pro-test.supabase.co/auth/v1/otp*', route => {
    smsAttempts++;
    return route.fulfill({
      status: 429,
      json: { code: 'over_sms_send_rate_limit', msg: 'Synthetic rate limit' },
    });
  });
  await page.goto('/');
  const captchaRetry = page.getByRole('button', { name: 'بارگذاری دوبارهٔ تأیید امنیتی' });
  await expect(captchaRetry).toBeVisible();
  await captchaRetry.click();
  await page.getByLabel('شماره موبایل', { exact: true }).fill('09123456789');
  const send = page.getByRole('button', { name: /ارسال کد تأیید/ });
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByRole('alert')).toContainText('درخواست‌های زیادی');
  await expect(page.getByRole('status')).toContainText('تلاش دوباره');
  await expect(send).toBeDisabled();
  expect(scriptAttempts).toBe(2);
  expect(smsAttempts).toBe(1);
});

test('entering and correcting the SMS code never rerenders the CAPTCHA', async ({ page }) => {
  let sends = 0;
  let attempts = 0;
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.turnstile = { render(element, options) {
      element.dataset.challenge = 'active';
      queueMicrotask(() => options.callback('synthetic-otp-challenge'));
      return 'widget';
    }, remove() {} };`,
  }));
  await page.route('**/auth/v1/otp', route => {
    sends++;
    expect(route.request().postDataJSON().gotrue_meta_security.captcha_token).toBe('synthetic-otp-challenge');
    return route.fulfill({ json: {} });
  });
  await page.route('**/auth/v1/verify', route => {
    attempts++;
    expect(route.request().postDataJSON().token).toBe('123456');
    expect(route.request().postDataJSON().gotrue_meta_security?.captcha_token).toBeUndefined();
    return route.fulfill({ status: 403, json: { code: 'otp_expired', msg: 'Synthetic invalid code' } });
  });
  await page.goto('/');
  await page.getByLabel('شماره موبایل', { exact: true }).fill('۰۹۱۲۳۴۵۶۷۸۹');
  await page.getByRole('button', { name: /ارسال کد تأیید/ }).click();
  await expect(page.getByLabel('کد تأیید')).toBeFocused();
  await expect(page.locator('[data-challenge]')).toHaveCount(0);
  await page.getByLabel('کد تأیید').fill('۱۲۳۴۵۶');
  await page.getByRole('button', { name: /تأیید و ورود/ }).click();
  await expect(page.getByRole('alert')).toContainText('کد تأیید صحیح نیست');
  await expect(page.locator('[data-challenge]')).toHaveCount(0);
  expect(sends).toBe(1);
  expect(attempts).toBe(1);
});

test('a hook timeout stays on the phone step and permits a fresh request after cooldown', async ({ page }) => {
  let sends = 0;
  await page.clock.install();
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.turnstile = { render(element, options) {
      element.dataset.challenge = 'active';
      queueMicrotask(() => options.callback('synthetic-otp-challenge'));
      return 'widget';
    }, remove() {} };`,
  }));
  await page.route('**/auth/v1/otp', route => {
    sends++;
    return sends === 1
      ? route.fulfill({
        status: 422,
        headers: {
          'x-supabase-api-version': '2024-01-01',
          'access-control-expose-headers': 'x-supabase-api-version',
        },
        json: { code: 'hook_timeout', message: 'Synthetic hook timeout' },
      })
      : route.fulfill({ json: {} });
  });
  await page.goto('/');
  await page.getByLabel('شماره موبایل', { exact: true }).fill('09123456789');
  const send = page.getByRole('button', { name: /ارسال کد تأیید/ });
  await send.click();
  await expect(page.getByRole('alert')).toContainText('کد آن فعال نیست');
  await expect(page.getByLabel('کد تأیید', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-challenge]')).toHaveCount(0);
  await expect(send).toBeDisabled();
  expect(sends).toBe(1);
  await page.clock.runFor(60_000);
  await send.click();
  await expect(page.getByLabel('کد تأیید', { exact: true })).toBeVisible();
  expect(sends).toBe(2);
});
