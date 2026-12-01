import { test, expect, type Page } from '@playwright/test';
import { setup, org, record, base, specialist } from './real-fixture';
import type { AuthoredSnapshot } from '../../src/professional/authoredPlan';
import { foodTotals, nutritionTotals } from '../../src/professional/studioModel';
import { CORRECTIVE_SEED } from '../../src/professional/training/corrective/seed';
async function arrange(page: Page, lostResponse = false, workout = false) {
  const fixture = await setup(page, { existing: true });
  if(workout){fixture.cases[0].answers.workout_days=3;fixture.cases[0].answers.training_type='resistance';}
  const snapshots: AuthoredSnapshot[] = [], requests: { p_key: string }[] = [];
  const archiveRequests: URL[] = [];
  let archiveFailure = false;
  await page.route('**/rest/v1/pro_authored_plans?*', route => {
    const url = new URL(route.request().url()), kind = url.searchParams.get('kind')?.replace('eq.', '');
    expect(url.searchParams.get('organization_id')).toBe('eq.' + org);
    expect(url.searchParams.get('record_id')).toBe('eq.' + record);
    if (!kind) {
      archiveRequests.push(url);
      if (archiveFailure) return route.fulfill({ status: 503, json: { message: 'Synthetic archive outage' } });
    }
    const rows = snapshots.filter(s => !kind || s.kind === kind).sort((a,b) => b.recorded_at.localeCompare(a.recorded_at) || a.id.localeCompare(b.id));
    const offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 11);
    return route.fulfill({ json: rows.slice(offset, offset + limit) });
  });
  await page.route('**/rest/v1/rpc/pro_save_authored_plan', async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    expect(body.p_org).toBe(org); expect(body.p_record).toBe(record); expect(body.p_revision).toBe(1);
    if (!snapshots.some(s => s.id === body.p_key)) snapshots.unshift({ id: body.p_key, kind: body.p_kind, content: body.p_content, intake_revision: body.p_revision, display_name: base.display_name, recorded_at: '2026-10-26T15:00:00Z' });
    if (lostResponse) { lostResponse = false; await route.abort('failed'); return; }
    await route.fulfill({ json: body.p_key });
  });
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto('/?view=cases');
  await page.getByRole('button', { name: 'بازکردن پرونده', exact: true }).click();
  await expect(page.getByText('آخرین تغییرات ذخیره شده‌اند', { exact: true })).toBeVisible();
  return { fixture, snapshots, requests, errors, archiveRequests, failArchive: (value: boolean) => { archiveFailure = value; } };
}
async function training(page: Page) {
  await page.getByRole('button', { name: 'برنامه تمرینی مراجع', exact: true }).click();
  await expect(page.locator('.pro-authored-editor')).toBeVisible();
}
async function chooseKind(page: Page, kind: string) {
  await page.getByRole('combobox', { name: 'نوع حرکت بعدی', exact: true }).click();
  await page.getByRole('option', { name: kind, exact: true }).click();
  await page.getByRole('button', { name: 'حرکت بعدی', exact: true }).click();
}
async function addExercise(page: Page, name: string) { await page.locator('.studio-bank').getByRole('button', { name, exact: true }).first().click(); }
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(await page.locator('dialog[open]').evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
}
test('linked groups: fill, reorder, retry lost response, reopen immutable version and PDF', async ({ page }) => {
  const state = await arrange(page, true); await training(page);
  await addExercise(page, 'پرس سینه هالتر');
  await chooseKind(page, 'سوپرست');
  await addExercise(page, 'نشر جانب دمبل'); await addExercise(page, 'نشر خم دمبل');
  await page.getByRole('spinbutton', { name: 'ست حرکت 2', exact: true }).fill('4');
  await chooseKind(page, 'تریپل‌ست');
  await addExercise(page, 'جلو بازو دمبل'); await addExercise(page, 'جلو بازو چکشی');
  await page.getByRole('checkbox', { name: 'تأیید برنامه اختصاصی متخصص' }).check();
  await expect(page.getByRole('button', { name: 'ثبت نسخهٔ تأییدشده', exact: true })).toBeDisabled();
  await addExercise(page, 'پشت بازو سیم‌کش');
  await page.getByRole('button', { name: 'پایین بردن گروه 1', exact: true }).click();
  await page.getByRole('checkbox', { name: 'تأیید برنامه اختصاصی متخصص' }).check();
  await noOverflow(page);
  await page.getByRole('button', { name: 'ثبت نسخهٔ تأییدشده', exact: true }).click();
  await expect(page.getByRole('button', { name: 'تلاش مجدد ثبت نسخه' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'نام حرکت 1', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'تلاش مجدد ثبت نسخه' }).click();
  await expect(page.getByRole('button', { name: 'PDF نسخه ثبت‌شده', exact: true })).toBeVisible();
  expect(state.requests).toHaveLength(2); expect(state.requests[0].p_key).toBe(state.requests[1].p_key); expect(state.snapshots).toHaveLength(1);
  const saved = state.snapshots[0].content; expect(saved.sections[0].lines[0].training?.kind).toBe(2); expect(saved.sections[0].lines[0].training?.sets).toBe(4);
  await page.getByRole('button', { name: 'بستن پنجره', exact: true }).click();
  await expect(page.getByRole('region', { name: 'آرشیو برنامه‌های اختصاصی', exact: true }).getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'آرشیو برنامه‌های اختصاصی', exact: true })).toContainText('تمرین اختصاصی');
  await training(page);
  await page.getByRole('button', { name: 'مشاهده نسخه', exact: true }).click();
  await expect(page.getByRole('region', { name: 'نسخه ذخیره‌شده' })).toContainText('سوپرست');
  await page.getByRole('button', { name: 'ساخت نسخه جدید', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: 'ست حرکت 1', exact: true })).toHaveValue('4');
  const popup = page.waitForEvent('popup'); await page.getByRole('button', { name: 'PDF', exact: true }).click();
  const print = await popup; await expect(print.locator('body')).toContainText('تریپل‌ست'); await expect(print.locator('body')).toContainText('مراجع تست');
  await expect(print.getByRole('region', {name:'مشخصات متخصص',exact:true})).toContainText(specialist.full_name);
  await expect(print.getByRole('region', {name:'مشخصات متخصص',exact:true})).toContainText(specialist.contact_phone);
  await expect(print.getByRole('region', {name:'مشخصات متخصص',exact:true})).toContainText(specialist.address);
  await print.pdf({path:test.info().outputPath('training.pdf'),format:'A4',printBackground:true}); await print.close();
  await page.locator('.studio-columns').evaluate(e=>e.scrollIntoView({block:'start'})); await page.screenshot({ path: test.info().outputPath('training-studio.png'), animations: 'disabled' });
  expect(state.errors).toEqual([]);
});
test('nutrition: real catalog grams, meal ordering, server engine, snapshots and separate day totals', async ({ page }) => {
  const state = await arrange(page,false,true);
  await page.getByRole('button', { name: 'تدوین اختصاصی تغذیه و سوابق', exact: true }).click();
  const first = page.locator('.studio-bank-list button').first(); await expect(first).toBeVisible(); await first.click();
  const weight = page.locator('.studio-food input[type=number]').first(); await weight.fill('125');
  await page.getByRole('button', { name: 'وعده', exact: true }).click();
  await page.getByRole('textbox', { name: 'نام وعده', exact: true }).fill('ناهار'); await first.click();
  await page.getByRole('button', { name: 'انتقال وعده به قبل', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'وعده‌های تغذیه' }).getByRole('button').first()).toHaveText('ناهار');
  await page.getByRole('checkbox', { name: 'تأیید برنامه اختصاصی متخصص' }).check();
  await page.getByRole('button', { name: 'ثبت نسخهٔ تأییدشده', exact: true }).click();
  await expect(page.getByRole('button', { name: 'PDF نسخه ثبت‌شده' })).toBeVisible();
  const saved = state.snapshots[0].content; expect(saved.sections[1].lines[0].food?.grams).toBe(125);
  expect(nutritionTotals(saved.sections).kcal).toBeCloseTo(foodTotals(saved.sections[0].lines[0].food!).kcal + foodTotals(saved.sections[1].lines[0].food!).kcal);
  await page.getByRole('button', { name: 'بستن پنجره', exact: true }).click();
  await expect(page.getByRole('region', { name: 'آرشیو برنامه‌های اختصاصی', exact: true }).getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'آرشیو برنامه‌های اختصاصی', exact: true })).toContainText('تغذیه اختصاصی');
  await page.getByRole('button', { name: 'تدوین اختصاصی تغذیه و سوابق', exact: true }).click();
  await page.getByRole('button', { name: 'ساخت نسخه جدید', exact: true }).click();
  expect(await page.locator('.studio-food input[type=number]').first().inputValue()).toBe('100');
  await page.getByRole('button', { name: 'صبحانه', exact: true }).click(); await expect(page.locator('.studio-food input[type=number]').first()).toHaveValue('125');
  page.once('dialog', d => d.accept()); await page.getByRole('button', { name: 'ساخت برنامه توسط به‌تن', exact: true }).click();
  await expect(page.getByText('پیش‌نویس موتور بر اساس پرونده آماده شد.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ثبت نسخهٔ تأییدشده', exact: true })).toBeDisabled();
  await expect(page.getByRole('navigation',{name:'نوع روز تغذیه'})).toBeVisible();
  await page.getByRole('button',{name:'روز تمرین',exact:true}).click();
  await expect(page.getByLabel('جمع تغذیه')).toContainText('روز تمرین');
  await noOverflow(page);
  await page.locator('.studio-columns').evaluate(e=>e.scrollIntoView({block:'start'})); await page.screenshot({ path: test.info().outputPath('nutrition-studio.png'), animations: 'disabled' });
  expect(state.errors).toEqual([]);
});
test('unsaved studio cannot be silently closed; subscription expiry keeps saved history readable', async ({ page }) => {
  const state = await arrange(page); await training(page); await addExercise(page, 'پرس سینه هالتر');
  page.once('dialog', d => d.dismiss()); await page.getByRole('button', { name: 'بستن پنجره', exact: true }).click();
  await expect(page.locator('.pro-authored-editor')).toBeVisible();
  await page.getByRole('checkbox', { name: 'تأیید برنامه اختصاصی متخصص' }).check(); await page.getByRole('button', { name: 'ثبت نسخهٔ تأییدشده', exact: true }).click();
  await expect(page.getByRole('button', { name: 'PDF نسخه ثبت‌شده' })).toBeVisible(); await page.getByRole('button', { name: 'بستن پنجره', exact: true }).click();
  state.fixture.expire(); await page.reload(); await page.getByRole('button', { name: 'بازکردن پرونده', exact: true }).click();
  await expect(page.getByRole('region', { name: 'آرشیو برنامه‌های اختصاصی', exact: true }).getByRole('article')).toHaveCount(1);
  await training(page);
  await expect(page.getByRole('button', { name: 'ثبت نسخهٔ تأییدشده', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'PDF', exact: true })).toBeVisible();
  expect(state.errors).toEqual([]);
});
test('case archive shows both authored kinds, pages older versions and opens the saved content and PDF', async ({ page }) => {
  const state = await arrange(page);
  const archive = page.getByRole('region', { name: 'آرشیو برنامه‌های اختصاصی', exact: true });
  await expect(archive.getByText('هنوز برنامهٔ اختصاصی ثبت نشده است.')).toBeVisible();
  for (let i = 0; i < 12; i++) state.snapshots.push({
    id: `40000000-0000-4000-8000-${String(i).padStart(12, '0')}`, kind: i % 2 ? 'nutrition' : 'training',
    content: { version: 1, title: `برنامه بایگانی ${i}`, reviewed: true, notes: 'یادداشت نسخه ثبت‌شده', sections: [{ title: 'بخش ذخیره‌شده', lines: [{ name: `محتوای نسخه ${i}`, details: 'دستور ثبت‌شده' }] }] },
    intake_revision: 1, display_name: 'نام هنگام ثبت', recorded_at: new Date(Date.UTC(2026, 9, 26, 12, i)).toISOString(),
  });
  const before = JSON.stringify(state.snapshots);
  await archive.getByRole('button', { name: 'به‌روزرسانی آرشیو اختصاصی' }).click();
  await expect(archive.getByRole('article')).toHaveCount(10);
  await expect(archive.getByRole('article').first()).toContainText('برنامه بایگانی 11');
  await expect(archive).toContainText('تمرین اختصاصی'); await expect(archive).toContainText('تغذیه اختصاصی');
  await archive.getByRole('button', { name: 'مشاهده برنامه اختصاصی', exact: true }).first().click();
  await expect(archive.getByRole('region', { name: 'مشاهده برنامه اختصاصی ذخیره‌شده' })).toContainText('محتوای نسخه 11');
  const popup = page.waitForEvent('popup'); await archive.getByRole('button', { name: 'PDF برنامه اختصاصی', exact: true }).first().click();
  const print = await popup; await expect(print.locator('body')).toContainText('محتوای نسخه 11'); await expect(print.locator('body')).toContainText('نام هنگام ثبت'); await print.close();
  await expect(archive.getByRole('article').first()).toContainText('تغذیه اختصاصی');
  const legacyNutrition=archive.getByRole('region',{name:'مشاهده برنامه اختصاصی ذخیره‌شده'});
  await expect(legacyNutrition).toContainText('مقادیر تغذیه‌ای ثبت نشده‌اند.');await expect(legacyNutrition).not.toContainText('۰ کالری');
  await archive.getByRole('button', { name: 'اختصاصی‌های قدیمی‌تر' }).click();
  await expect(archive.getByRole('article')).toHaveCount(2);
  await expect(archive.getByRole('article').first()).toContainText('برنامه بایگانی 1');
  await expect(archive.getByRole('button', { name: 'اختصاصی‌های قدیمی‌تر' })).toBeDisabled();
  await expect(archive.getByRole('region', { name: 'مشاهده برنامه اختصاصی ذخیره‌شده' })).toHaveCount(0);
  await archive.getByRole('button', { name: 'اختصاصی‌های جدیدتر' }).click();
  await expect(archive.getByRole('article')).toHaveCount(10);
  await archive.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('case-authored-archive.png'), animations: 'disabled' });
  expect(JSON.stringify(state.snapshots)).toBe(before); expect(state.requests).toHaveLength(0);
  expect(state.archiveRequests.some(u => u.searchParams.get('offset') === '10')).toBe(true);
  expect(state.errors).toEqual([]);
});
test('archive read failures are visible and retryable without changing the case or hiding saved programs as empty', async ({ page }) => {
  const state = await arrange(page);
  const archive = page.getByRole('region', { name: 'آرشیو برنامه‌های اختصاصی', exact: true });
  await expect(archive.getByText('هنوز برنامهٔ اختصاصی ثبت نشده است.')).toBeVisible();
  state.failArchive(true);
  await archive.getByRole('button', { name: 'به‌روزرسانی آرشیو اختصاصی' }).click();
  await expect(archive.getByRole('alert')).toContainText('دریافت آرشیو برنامه‌های اختصاصی انجام نشد');
  await expect(archive.getByText('هنوز برنامهٔ اختصاصی ثبت نشده است.')).toHaveCount(0);
  state.failArchive(false);
  await archive.getByRole('button', { name: 'به‌روزرسانی آرشیو اختصاصی' }).click();
  await expect(archive.getByRole('alert')).toHaveCount(0);
  await expect(archive.getByText('هنوز برنامهٔ اختصاصی ثبت نشده است.')).toBeVisible();
  await expect(page.getByText('آخرین تغییرات ذخیره شده‌اند', { exact: true })).toBeVisible();
  expect(state.requests).toHaveLength(0); expect(state.errors).toEqual([]);
});
test('all studio navigation pages use actual organization state on desktop and mobile', async ({ page }) => {
  await setup(page, { existing: true }); await page.goto('/?view=cases');
  await page.getByRole('button', { name: 'نمای کلی', exact: true }).click(); await expect(page.locator('.studio-stats')).toContainText('۱');
  for(const label of ['برنامه تمرینی','برنامه غذایی','سوابق برنامه‌ها'])await expect(page.getByRole('button',{name:label,exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'استودیوی تغذیه',exact:false}).click(); await expect(page.getByText('انتخاب مراجع برای برنامه غذایی',{exact:true})).toBeVisible();
  await page.getByRole('button', { name: 'حساب و تنظیمات', exact: true }).click(); await expect(page.locator('.studio-settings')).toContainText('مالک');
  await page.getByRole('button', { name: 'اشتراک و ظرفیت', exact: true }).click(); await expect(page.getByText('جزئیات اعتبار فضای کاری', { exact: true })).toBeVisible();
  await page.evaluate(() => document.documentElement.classList.add('dark')); await page.getByRole('button', { name: 'نمای کلی', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('overview-dark.png'), fullPage: true, animations: 'disabled' });
});

test('corrective category searches both languages and saves an individualized timed dose with stable identity',async({page})=>{
 const state=await arrange(page);await training(page);
 await page.getByRole('button',{name:'بانک حرکات اصلاحی',exact:true}).click();
 await page.getByRole('searchbox',{name:'جستجوی حرکت اصلاحی'}).fill('Knee to Wall');
 await page.locator('.corrective-bank .studio-bank-list button').first().click();
 const detail=page.getByRole('region',{name:'اطلاعات حرکت اصلاحی'});await expect(detail).toContainText('پیش‌نویس');
 await detail.getByRole('checkbox').check();await detail.getByRole('button',{name:'افزودن حرکت اصلاحی به برنامه'}).click();
 await expect(page.getByRole('spinbutton',{name:'ست حرکت 1',exact:true})).toHaveValue('');
 await page.getByRole('spinbutton',{name:'ست حرکت 1',exact:true}).fill('2');
 await page.getByRole('combobox',{name:'نوع دوز حرکت 1'}).click();await page.getByRole('option',{name:'زمان نگه‌داری',exact:true}).click();
 await page.getByRole('spinbutton',{name:'زمان (ثانیه) حرکت 1',exact:true}).fill('20');await page.getByRole('spinbutton',{name:'استراحت (ثانیه) حرکت 1',exact:true}).fill('30');
 await page.screenshot({path:test.info().outputPath('corrective-studio.png'),animations:'disabled'});
 await page.getByRole('checkbox',{name:'تأیید برنامه اختصاصی متخصص'}).check();await page.getByRole('button',{name:'ثبت نسخهٔ تأییدشده',exact:true}).click();
 await expect(page.getByRole('button',{name:'PDF نسخه ثبت‌شده'})).toBeVisible();const line=state.snapshots[0].content.sections[0].lines[0];expect(line.exercise?.id).toMatch(/^ce-/);expect(line.training?.seconds).toBe(20);expect(line.training?.reps).toBe(0);
 const popup=page.waitForEvent('popup');await page.getByRole('button',{name:'PDF نسخه ثبت‌شده'}).click();const print=await popup;await expect(print.locator('body')).toContainText('20 ثانیه');await print.close();await noOverflow(page);
});

test('specialist nutrition retains several menus per meal through save, reopen and PDF',async({page})=>{
 const state=await arrange(page);await page.getByRole('button',{name:'تدوین اختصاصی تغذیه و سوابق',exact:true}).click();
 const bank=page.locator('.studio-bank-list button').first();await bank.click();
 await page.getByRole('button',{name:'منوی جدید',exact:true}).click();await bank.click();const grams=page.locator('.studio-editor .studio-food input[type=number]').first();await grams.fill('150');await expect(grams).toHaveValue('150');
 await expect(page.locator('.studio-editor .studio-menu-table tbody tr')).toHaveCount(2);
 await page.locator('.studio-editor .studio-menu-table').scrollIntoViewIfNeeded();await noOverflow(page);
 await page.screenshot({path:test.info().outputPath('nutrition-multiple-menus.png'),animations:'disabled'});
 await page.getByRole('checkbox',{name:'تأیید برنامه اختصاصی متخصص'}).check();await page.getByRole('button',{name:'ثبت نسخهٔ تأییدشده',exact:true}).click();await expect(page.getByRole('button',{name:'PDF نسخه ثبت‌شده'})).toBeVisible();
 expect(state.snapshots[0].content.sections[0].alternatives).toHaveLength(1);
 expect(state.snapshots[0].content.sections[0].alternatives![0].lines[0].food?.grams).toBe(150);
 await page.getByRole('button',{name:'بستن پنجره',exact:true}).click();
 const archive=page.getByRole('region',{name:'آرشیو برنامه‌های اختصاصی',exact:true});await archive.getByRole('button',{name:'مشاهده برنامه اختصاصی',exact:true}).click();
 const archived=archive.getByRole('region',{name:'مشاهده برنامه اختصاصی ذخیره‌شده',exact:true});await expect(archived.locator('.studio-menu-table tbody tr')).toHaveCount(2);await expect(archived).toContainText('۱۵۰ گرم');
 await page.getByRole('button',{name:'تدوین اختصاصی تغذیه و سوابق',exact:true}).click();await page.getByRole('button',{name:'مشاهده نسخه',exact:true}).click();
 await expect(page.getByRole('region',{name:'نسخه ذخیره‌شده'}).locator('.studio-menu-table tbody tr')).toHaveCount(2);
 const popup=page.waitForEvent('popup');await page.getByRole('button',{name:'PDF',exact:true}).click();const print=await popup;await expect(print.locator('tbody tr')).toHaveCount(2);await expect(print.locator('body')).toContainText('۱۵۰ گرم');await print.close();
});

test('automatic Pro menu count accepts five and returns exactly five distinct choices in each slot',async({page})=>{
 const state=await setup(page,{existing:true});Object.assign(state.cases[0].answers,{weight_kg:85,height_cm:180,gender:'male',pregnancy_status:'not_applicable',activity_level:'moderate'});
 await page.goto('/?view=cases');await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();await page.getByRole('combobox',{name:'تعداد منو',exact:true}).click();await page.getByRole('option',{name:'۵',exact:true}).click();
 await page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true}).click();
 const preview=page.locator('.pro-plan-preview');await expect(preview).toBeVisible();await expect(preview.locator('ol')).toHaveCount(6);for(const list of await preview.locator('ol').all())await expect(list.locator('li')).toHaveCount(5);
 await expect(page.locator('a.pro-help-link')).toHaveAttribute('href','https://t.me/Behtan_Support');
});

test('studio generation retries the same request but changes identity when menu count changes after a lost response',async({page})=>{
 const state=await arrange(page), sent:{key:string;count:number}[]=[];
 page.on('request',request=>{if(request.url().endsWith('/api/pro-plan')&&request.method()==='POST'){const body=request.postDataJSON();if(body.action==='generate')sent.push(body);}});
 await page.getByRole('button',{name:'تدوین اختصاصی تغذیه و سوابق',exact:true}).click();
 const editor=page.locator('.pro-authored-editor'), generate=editor.getByRole('button',{name:'ساخت برنامه توسط به‌تن',exact:true});
 for(let attempt=0;attempt<2;attempt++){
  state.fixture.failGenerationNext();await generate.click();await expect(editor.getByRole('alert')).toBeVisible();await expect(generate).toBeEnabled();
 }
 expect(sent).toHaveLength(2);expect(sent[0].key).toBe(sent[1].key);
 await editor.getByRole('combobox',{name:'تعداد منوی ساخت در استودیو',exact:true}).click();await page.getByRole('option',{name:'۲',exact:true}).click();
 await generate.click();await expect(editor.getByRole('status')).toContainText('پیش‌نویس موتور');
 expect(sent).toHaveLength(3);expect(sent[2].key).not.toBe(sent[0].key);expect(sent[2].count).toBe(2);
 await expect(editor.locator('.studio-editor .studio-menu-table tbody tr')).toHaveCount(2);
});

test('switching private corrective exercises resets the editor to the selected identity before saving',async({page})=>{
 await arrange(page);const rows=[
  {...structuredClone(CORRECTIVE_SEED[0]),id:'custom-10000000-0000-4000-8000-000000000001',nameFa:'حرکت اختصاصی الف',ownerOrg:org,revision:1},
  {...structuredClone(CORRECTIVE_SEED[1]),id:'custom-10000000-0000-4000-8000-000000000002',nameFa:'حرکت اختصاصی ب',ownerOrg:org,revision:3},
 ];
 const writes: { p_exercise: (typeof rows)[number]; p_expected: number }[] = [];
 await page.route('**/rest/v1/rpc/pro_corrective_bank',route=>route.fulfill({json:rows}));
 await page.route('**/rest/v1/rpc/pro_save_corrective_exercise',route=>{const body=route.request().postDataJSON();writes.push(body);return route.fulfill({json:{...body.p_exercise,revision:body.p_expected+1}});});
 await training(page);await page.getByRole('button',{name:'بانک حرکات اصلاحی',exact:true}).click();
 const bank=page.locator('.corrective-bank .studio-bank-list');await bank.getByRole('button',{name:/حرکت اختصاصی الف/}).click();
 await expect(page.getByRole('textbox',{name:'نام فارسی',exact:true})).toHaveValue('حرکت اختصاصی الف');
 await bank.getByRole('button',{name:/حرکت اختصاصی ب/}).click();
 const name=page.getByRole('textbox',{name:'نام فارسی',exact:true});await expect(name).toHaveValue('حرکت اختصاصی ب');await name.fill('ویرایش حرکت ب');
 await page.getByRole('button',{name:'ذخیره اطلاعات حرکت',exact:true}).click();await expect.poll(()=>writes.length).toBe(1);
 expect(writes[0].p_exercise.id).toBe(rows[1].id);expect(writes[0].p_expected).toBe(3);expect(writes[0].p_exercise.nameFa).toBe('ویرایش حرکت ب');
});

test('home exercise banks, Persian start date and next-day flow persist a separated two-day program and PDF',async({page})=>{
 const state=await arrange(page);await training(page);
 for(const [label,option]of[['سال تاریخ شروع تمرین','۱۴۰۵'],['ماه تاریخ شروع تمرین','آبان'],['روز تاریخ شروع تمرین','۲۰']]){await page.getByRole('combobox',{name:label,exact:true}).click();await page.getByRole('option',{name:option,exact:true}).click();}
 await page.getByRole('button',{name:'بانک حرکات در منزل',exact:true}).click();
 const search=page.getByRole('searchbox',{name:'جستجوی حرکت',exact:true});await search.fill('پرس سینه دمبل روی زمین');await addExercise(page,'پرس سینه دمبل روی زمین');
 await page.getByRole('button',{name:'حرکت بعدی',exact:true}).click();await search.fill('پشت بازو با کش از بالا');await addExercise(page,'پشت بازو با کش از بالا');
 await page.getByRole('button',{name:'حرکات روز دوم',exact:true}).click();await search.fill('اسکوات وزن بدن');await addExercise(page,'اسکوات وزن بدن');
 await expect(page.getByRole('combobox',{name:'تعداد روزهای برنامه',exact:true})).toContainText('۲ روز');
 const days=page.getByRole('navigation',{name:'جلسات تمرین'});await days.getByRole('button',{name:'روز اول',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'نام حرکت 1',exact:true})).toHaveValue('پرس سینه دمبل روی زمین');await expect(page.getByRole('textbox',{name:'نام حرکت 2',exact:true})).toHaveValue('پشت بازو با کش از بالا');
 await days.getByRole('button',{name:'روز دوم',exact:true}).click();await expect(page.getByRole('textbox',{name:'نام حرکت 1',exact:true})).toHaveValue('اسکوات وزن بدن');
 await noOverflow(page);await page.screenshot({path:test.info().outputPath('home-training-days.png'),animations:'disabled'});
 await page.getByRole('checkbox',{name:'تأیید برنامه اختصاصی متخصص'}).check();await page.getByRole('button',{name:'ثبت نسخهٔ تأییدشده',exact:true}).click();await expect(page.getByRole('button',{name:'PDF نسخه ثبت‌شده'})).toBeVisible();
 expect(state.snapshots[0].content.startDate).toBe('2026-11-11');expect(state.snapshots[0].content.sections).toHaveLength(2);expect(state.snapshots[0].content.sections[0].lines).toHaveLength(2);
 const popup=page.waitForEvent('popup');await page.getByRole('button',{name:'PDF نسخه ثبت‌شده'}).click();const print=await popup;await expect(print.locator('body')).toContainText('تاریخ شروع: ۱۴۰۵');await expect(print.locator('body')).toContainText('روز دوم');await expect(print.locator('body')).toContainText('اسکوات وزن بدن');await print.close();
});

test('overview client shortcut opens the complete directory and searches formatted Persian mobile numbers',async({page})=>{
 const state=await setup(page,{existing:true});state.cases.push({...structuredClone(state.cases[0]),id:'30000000-0000-4000-8000-000000000002',display_name:'شاگرد دوم',phone:'989111234568'});
 await page.goto('/?view=cases');await expect(page.locator('.pro-directory-list>li')).toHaveCount(2);await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).first().click();
 await expect(page.getByText('آخرین تغییرات ذخیره شده‌اند',{exact:true})).toBeVisible();await page.getByRole('button',{name:'نمای کلی',exact:true}).click();
 await page.getByRole('button',{name:'مشاهده همه مراجعان',exact:true}).click();await expect(page.locator('.pro-directory-list>li')).toHaveCount(2);await expect(page.getByText('آخرین تغییرات ذخیره شده‌اند',{exact:true})).toHaveCount(0);
 await page.getByRole('searchbox',{name:'جست‌وجوی پرونده',exact:true}).fill('۰۹۱۱ ۱۲۳ ۴۵۶۸');await page.getByRole('searchbox',{name:'جست‌وجوی پرونده',exact:true}).press('Enter');await expect(page.locator('.pro-directory-list>li')).toHaveCount(1);await expect(page.locator('.pro-directory-list')).toContainText('شاگرد دوم');
 await page.getByRole('button',{name:'نمایش همه مراجعان',exact:true}).click();await expect(page.locator('.pro-directory-list>li')).toHaveCount(2);
});

test('returning to the complete directory asks before discarding unsaved case changes',async({page})=>{
 const state=await arrange(page);const weight=page.getByRole('spinbutton',{name:'وزن (کیلوگرم)',exact:true});await weight.fill('95');
 await page.getByRole('button',{name:'اشتراک و ظرفیت',exact:true}).click();await expect(page.getByRole('heading',{name:'اشتراک و ظرفیت',exact:true})).toBeVisible();
 page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'مراجعان',exact:true}).click();await expect(weight).toHaveValue('95');
 page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'مراجعان',exact:true}).click();await expect(page.locator('.pro-directory-list>li')).toHaveCount(1);expect(state.requests).toHaveLength(0);
});

test('quick navigation reaches training editor, catalog and preview without losing the selected day',async({page})=>{
 await arrange(page);await training(page);
 const nav=page.getByRole('navigation',{name:'دسترسی سریع برنامه‌ساز'});
 await nav.getByRole('button',{name:'ویرایش برنامه',exact:true}).click();
 await expect(page.locator('.studio-editor')).toBeFocused();
 await page.getByRole('button',{name:'حرکات روز دوم',exact:true}).click();
 await nav.getByRole('button',{name:'افزودن از بانک',exact:true}).click();
 await expect(page.locator('.studio-bank')).toBeFocused();
 await expect(page.locator('.studio-destination')).toContainText('روز دوم');
 await page.getByRole('searchbox',{name:'جستجوی حرکت'}).fill('اسکوات');
 await page.locator('.studio-bank-list button').first().click();
 await nav.getByRole('button',{name:'پیش‌نمایش',exact:true}).click();
 await expect(page.getByLabel('پیش‌نمایش زنده برنامه')).toBeFocused();
 await expect(page.getByLabel('پیش‌نمایش زنده برنامه')).toContainText('روز دوم');
 await noOverflow(page);
 await page.screenshot({path:test.info().outputPath('training-quick-navigation.png')});
});

test('nutrition catalog has a clear destination and no-match state',async({page})=>{
 await arrange(page);await page.getByRole('button',{name:'تدوین اختصاصی تغذیه و سوابق',exact:true}).click();
 await expect(page.locator('.studio-bank-list button').first()).toBeVisible();
 await page.getByRole('searchbox',{name:'جستجوی ماده غذایی'}).fill('نامی که وجود ندارد');
 await expect(page.getByText('ماده‌ای با این جستجو پیدا نشد؛ نام یا دسته را تغییر دهید.')).toBeVisible();
 await page.getByRole('searchbox',{name:'جستجوی ماده غذایی'}).fill('');
 await page.locator('.studio-bank-list button').first().click();
 await expect(page.locator('.nutrition-studio>.studio-notice')).toContainText('اضافه شد');
 await page.getByRole('navigation',{name:'دسترسی سریع برنامه‌ساز'}).getByRole('button',{name:'ویرایش برنامه'}).click();
 await expect(page.locator('.studio-editor')).toBeFocused();await noOverflow(page);
 await page.screenshot({path:test.info().outputPath('nutrition-quick-navigation.png')});
});
