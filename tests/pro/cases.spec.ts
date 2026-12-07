import {setJalaliDate} from '../set-jalali-date';
import { expect, test } from "@playwright/test";
import { setup, fillNew, specialist, base } from "./real-fixture";
test("create actual record, save, generate menus, save plan and print Persian PDF", async ({
  page,
}, info) => {
  const state = await setup(page);
  await page.goto("/?view=cases");
  await fillNew(page);
  await page
    .getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true })
    .click();
  await expect(
    page.getByText("اطلاعات پرونده ذخیره شد.", { exact: true }),
  ).toBeVisible();
  expect(state.cases).toHaveLength(1);
  await setJalaliDate(page,'تاریخ برنامه','2026-11-09');
  let finishGeneration!: () => void;
  const delayed = new Promise<void>(resolve => { finishGeneration = resolve; });
  await page.route('**/api/pro-plan', async route => {
    if (route.request().method() === 'POST' && route.request().postDataJSON().action === 'generate') await delayed;
    await route.fallback();
  });
  await page
    .getByRole("button", { name: "تولید و پیش‌نمایش برنامه", exact: true })
    .click();
  try {
    const loading = page.getByRole('dialog', { name: 'در حال ساخت برنامه غذایی' });
    await expect(loading.getByRole('status')).toContainText('در حال محاسبه و چیدن منوها');
    await expect(loading.getByRole('button', { name: 'بستن پنجره' })).toBeDisabled();
  } finally {
    finishGeneration();
  }
  await expect(page.locator(".pro-plan-preview")).toBeVisible();
  await page
    .getByRole("button", { name: "ذخیره این برنامه", exact: true })
    .click();
  await expect(
    page.getByText("برنامه ذخیره شد و برای خروجی PDF آماده است.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(state.plans).toHaveLength(1);
  expect(state.plans[0].plan.date).toBe('2026-11-09');
  await page.screenshot({
    path: info.outputPath("real-plan.png"),
    fullPage: true,
  });
  const popupEvent = page.waitForEvent("popup");
  await page
    .getByRole("button", { name: "خروجی PDF / چاپ", exact: true })
    .click();
  const popup = await popupEvent;
  await expect(popup.locator("h1")).toContainText("برنامه غذایی");
  await expect(popup.locator("header")).toContainText("مراجع تست");
  await expect(popup.locator("table").first()).toBeVisible();
  const firstMeal = popup.locator('.meal-table').first();
  await expect(firstMeal.locator('thead h2')).toContainText('صبحانه');
  await expect(firstMeal.locator('.day-label')).toHaveCount(0);
  await expect(firstMeal.locator('tbody tr')).toHaveCount(4);
  const pdf = await popup.pdf({ path: info.outputPath('nutrition-plan.pdf'), preferCSSPageSize: true, printBackground: true });
  expect(pdf.toString('latin1')).toContain('/ToUnicode');
  await expect(popup.getByRole('region', {name:'مشخصات متخصص',exact:true})).toContainText(specialist.full_name);
  await expect(popup.getByRole('region', {name:'مشخصات متخصص',exact:true})).toContainText(specialist.contact_phone);
  await expect(popup.getByRole('region', {name:'مشخصات متخصص',exact:true})).toContainText(specialist.address);
});
test("new record starts without mock identity or measurements", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/?view=cases");
  await page.getByRole("button", { name: "پرونده جدید", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "نام مراجع", exact: true }),
  ).toHaveValue("");
  await expect(
    page.getByRole("spinbutton", { name: "وزن (کیلوگرم)", exact: true }),
  ).toHaveValue("");
  await expect(
    page.getByRole("combobox", { name: "سال تولد", exact: true }),
  ).toContainText("سال");
  await expect(
    page.getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true }),
  ).toBeDisabled();
});
test("lost response retries same committed create without duplicate", async ({
  page,
}) => {
  const s = await setup(page);
  await page.goto("/?view=cases");
  await fillNew(page);
  s.failNext();
  await page
    .getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "تلاش مجدد ذخیره", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "تلاش مجدد ذخیره", exact: true })
    .click();
  await expect(
    page.getByText("اطلاعات پرونده ذخیره شد.", { exact: true }),
  ).toBeVisible();
  expect(s.cases).toHaveLength(1);
  expect(s.requests[0].p_key).toBe(s.requests[1].p_key);
});
test("validation failure allows correction and a fresh save", async ({
  page,
}) => {
  const s = await setup(page);
  await page.goto("/?view=cases");
  await fillNew(page);
  s.invalidNext();
  await page
    .getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("نام، شماره تماس");
  await page.getByRole("tab", { name: "مشخصات اولیه" }).click();
  await expect(
    page.getByRole("textbox", { name: "نام مراجع", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("textbox", { name: "نام مراجع", exact: true })
    .fill("نام اصلاح‌شده");
  await page
    .getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true })
    .click();
  await expect(
    page.getByText("اطلاعات پرونده ذخیره شد.", { exact: true }),
  ).toBeVisible();
  expect(s.cases[0].display_name).toBe("نام اصلاح‌شده");
});
test("edit invalidates safety confirmation and generation until saved", async ({
  page,
}) => {
  await setup(page, { existing: true });
  await page.goto("/?view=cases");
  await page
    .getByRole("button", { name: "بازکردن پرونده", exact: true })
    .click();
  await page
    .getByRole("spinbutton", { name: "وزن (کیلوگرم)", exact: true })
    .fill("76");
  await expect(
    page.getByRole("button", { name: "تولید و پیش‌نمایش برنامه", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true }),
  ).toBeDisabled();
  await page.getByRole("tab", { name: "ایمنی پزشکی" }).click();
  await page
    .getByText("پاسخ‌های ثبت‌شده را با مراجع بررسی کردم.", { exact: true })
    .check();
  await page
    .getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true })
    .click();
  await expect(
    page.getByText("اطلاعات پرونده ذخیره شد.", { exact: true }),
  ).toBeVisible();
});
test("stale update cannot overwrite another saved intake", async ({ page }) => {
  const s = await setup(page, { existing: true });
  await page.goto("/?view=cases");
  await page
    .getByRole("button", { name: "بازکردن پرونده", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "نام مراجع", exact: true })
    .fill("نام ویرایش‌شده");
  s.staleNext();
  await page
    .getByRole("button", { name: "ذخیره اطلاعات پرونده", exact: true })
    .click();
  await expect(
    page.getByText(
      "این پرونده در جای دیگری تغییر کرده است. آخرین نسخه را دریافت کنید.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(s.cases[0].display_name).toBe("مراجع تست");
  await expect(
    page.getByRole("button", { name: "تولید و پیش‌نمایش برنامه", exact: true }),
  ).toBeDisabled();
});


test('network and parent focus refresh preserve unsaved intake; recovery allows save', async ({ page }) => {
  const state = await setup(page, { existing:true });
  await page.goto('/?view=cases');
  await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
  const weight=page.getByRole('spinbutton',{name:'وزن (کیلوگرم)',exact:true});
  await weight.fill('76');
  state.network(false);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/اتصال موقتاً برقرار نیست؛ تغییرات شما حفظ شده‌اند/)).toBeVisible();
  await expect(weight).toHaveValue('76');
  await expect(weight).toBeEnabled();
  state.network(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/اتصال موقتاً برقرار نیست؛ تغییرات شما حفظ شده‌اند/)).toHaveCount(0);
  await expect(weight).toHaveValue('76');
  await page.getByRole('tab',{name:'ایمنی پزشکی'}).click();
  await page.getByText('پاسخ‌های ثبت‌شده را با مراجع بررسی کردم.',{exact:true}).check();
  await page.getByRole('button',{name:'ذخیره اطلاعات پرونده',exact:true}).click();
  await expect(page.getByText('اطلاعات پرونده ذخیره شد.',{exact:true})).toBeVisible();
  expect(state.cases[0].answers.weight_kg).toBe(76);
});

test('periodic network check preserves an edited name', async ({ page }) => {
  const state = await setup(page, {existing:true});
  await page.clock.install();
  await page.goto('/?view=cases');
  await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
  const name=page.getByRole('textbox',{name:'نام مراجع',exact:true});
  await name.fill('نام ذخیره‌نشده');
  state.network(false);
  await page.clock.fastForward(31000);
  await expect(page.getByText(/اتصال موقتاً برقرار نیست؛ تغییرات شما حفظ شده‌اند/)).toBeVisible();
  await expect(name).toHaveValue('نام ذخیره‌نشده');
});

test('server generation and publish response loss retries do not duplicate snapshots', async ({ page }) => {
  const state=await setup(page,{existing:true});
  await page.goto('/?view=cases');
  await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
  state.failGenerationNext();
  const generate=page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true});
  await generate.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await generate.click();
  await expect(page.locator('.pro-plan-preview')).toBeVisible();
  expect(state.draftMap.size).toBe(1);
  state.failPlanNext();
  const save=page.getByRole('button',{name:'ذخیره این برنامه',exact:true});
  await save.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await save.click();
  await expect(page.getByText('برنامه ذخیره شد و برای خروجی PDF آماده است.',{exact:true})).toBeVisible();
  expect(state.plans).toHaveLength(1);
});


test('server search and pagination find a case beyond the first page',async({page})=>{
 const state=await setup(page);
 for(let i=0;i<31;i++)state.cases.push({id:crypto.randomUUID(),organization_id:'20000000-0000-4000-8000-000000000001',display_name:'مراجع '+i,phone:'',answers:{...base,display_name:'مراجع '+i},revision:1,updated_at:'2026-10-21T00:00:00Z',archived_at:null,archive_revision:0});
 await page.goto('/?view=cases');
 await expect(page.getByRole('button',{name:'بازکردن پرونده',exact:true})).toHaveCount(25);
 await page.getByRole('button',{name:'صفحه بعد',exact:true}).click();
 await expect(page.getByRole('button',{name:'بازکردن پرونده',exact:true})).toHaveCount(6);
 await page.getByLabel('جست‌وجوی پرونده').fill('مراجع 30');
 await page.getByRole('searchbox',{name:'جست‌وجوی پرونده',exact:true}).press('Enter');
 await expect(page.getByRole('button',{name:'بازکردن پرونده',exact:true})).toHaveCount(1);
 await expect(page.getByText('مراجع 30',{exact:true})).toBeVisible();
});

test('expired license preserves case access while disabling edits',async({page})=>{
 const state=await setup(page,{existing:true});state.expire();
 await page.goto('/?view=cases');
 await expect(page.getByRole('button',{name:'پرونده جدید',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'نام مراجع',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'ذخیره اطلاعات پرونده',exact:true})).toBeDisabled();
 await expect(page.getByRole('status').filter({
   hasText:'مشاهده سوابق و خروجی PDF فعال است',
 })).toBeVisible();
});

test('service diagnostic distinguishes missing configuration from missing API',async({page})=>{
 await setup(page);await page.goto('/?view=cases');
 await page.getByRole('button',{name:'حساب و تنظیمات',exact:true}).click();
 await page.getByText('بررسی فنی سرویس ساخت برنامه',{exact:true}).click();
 await page.route('**/api/pro-plan',r=>r.fulfill({json:{ready:false,missing:['SUPABASE_SERVICE_ROLE_KEY']}}));
 await page.getByRole('button',{name:'بررسی سرویس ساخت برنامه',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'SUPABASE_SERVICE_ROLE_KEY'})).toBeVisible();
 await page.route('**/api/pro-plan',r=>r.fulfill({status:404,body:'Not found'}));
 await page.getByRole('button',{name:'بررسی سرویس ساخت برنامه',exact:true}).click();
 await expect(page.getByText(/API این انتشار موجود نیست/)).toBeVisible();
});

test('manual allergy notes persist separately and the budget and diet labels match the form',async({page})=>{
 const state=await setup(page,{existing:true});await page.goto('/?view=cases');
 await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
 await page.getByRole('tab',{name:'ترجیحات غذایی'}).click();
 await page.getByRole('combobox',{name:'میزان بودجه موردنظر',exact:true}).click();
 await page.getByRole('option',{name:'بدون محدودیت مالی',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'الگوی غذایی',exact:true})).toContainText('بدون محدودیت');
 await page.getByRole('textbox',{name:'حساسیت‌های دیگر',exact:true}).fill('کیوی؛ فقط ثبت در پرونده');
 await expect(page.getByText('صرفاً ثبت در پرونده؛',{exact:false})).toBeVisible();
 await page.getByRole('tab',{name:'ایمنی پزشکی'}).click();
 await page.getByRole('checkbox',{name:'پاسخ‌های ثبت‌شده را با مراجع بررسی کردم.'}).check();
 await page.getByRole('button',{name:'ذخیره اطلاعات پرونده',exact:true}).click();
 await expect(page.getByText('اطلاعات پرونده ذخیره شد.',{exact:true})).toBeVisible();
 expect(state.cases[0].answers.custom_allergy_notes).toBe('کیوی؛ فقط ثبت در پرونده');
 expect(state.cases[0].answers.protein_budget).toBe('performance');
 expect(state.cases[0].answers.allergies).toEqual([]);
 await page.reload();await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
 await page.getByRole('tab',{name:'ترجیحات غذایی'}).click();
 await expect(page.getByRole('textbox',{name:'حساسیت‌های دیگر',exact:true})).toHaveValue('کیوی؛ فقط ثبت در پرونده');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await page.screenshot({path:test.info().outputPath('case-diet-mobile.png'),fullPage:true});
});

test('a genuine catalog shortage stays visible and preserves the requested count',async({page})=>{
 await setup(page,{existing:true});const sent: { count: number }[] = [];
 const trace='a3f95e2b-ee11-49cf-baf9-3e4582832522';
 await page.route('**/api/pro-plan',async route=>{
  const body=route.request().postDataJSON();
  if(body.action==='generate'){sent.push(body);return route.fulfill({status:422,headers:{'X-Request-Id':trace},json:{error:'PRO_MENU_COUNT_UNAVAILABLE'}});}
  await route.fallback();
 });
 await page.goto('/?view=cases');await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
 await page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true}).click();
 const feedback=page.locator('.pro-generation-feedback');await expect(feedback.getByRole('alert')).toContainText(trace);
 await expect(feedback).toBeFocused();await expect(feedback).toBeInViewport();
 await expect(page.locator('.pro-plan-preview')).toHaveCount(0);expect(sent).toHaveLength(1);expect(sent[0].count).toBe(4);
 await expect(page.getByRole('combobox',{name:'تعداد منو',exact:true})).toContainText('۴');
 await expect(page.getByRole('button',{name:'ساخت با ۱ منو برای هر وعده',exact:true})).toHaveCount(0);
 await page.screenshot({path:test.info().outputPath('menu-shortage-feedback.png')});
});

test('the real engine delivers and saves the selected 2–5 distinct menus for a low-calorie case',async({page})=>{
 const state=await setup(page,{existing:true});await page.goto('/?view=cases');
 await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
 for(const count of [2,3,4,5]){
  await page.getByRole('combobox',{name:'تعداد منو',exact:true}).click();await page.getByRole('option',{name:count.toLocaleString('fa-IR'),exact:true}).click();
  await page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true}).click();
  const preview=page.locator('.pro-plan-preview');await expect(preview).toBeVisible();
  for(const list of await preview.locator('ol').all())await expect(list.locator('li')).toHaveCount(count);
  const draft=[...state.draftMap.values()].at(-1)!;
  expect(draft.plan.requested_menus).toBe(count);
  for(const day of draft.plan.days)for(const slot of day.slots)expect(new Set(slot.options.map(m=>m.components.map(c=>c.foodItem.id).sort().join('|'))).size).toBe(count);
  if(count===5){
   await page.getByRole('button',{name:'ذخیره این برنامه',exact:true}).click();
   await expect(page.getByText('برنامه ذخیره شد و برای خروجی PDF آماده است.',{exact:true})).toBeVisible();
   expect(state.plans[0].plan.requested_menus).toBe(5);
  }
  await page.getByRole('button',{name:'بستن پنجره',exact:true}).click();
 }
});

test('a one-menu generation failure stays visible without suggesting an unrelated menu-count retry',async({page})=>{
 await setup(page,{existing:true});const sent: { count: number }[] = [];
 await page.route('**/api/pro-plan',async route=>{
  const body=route.request().postDataJSON();if(body.action!=='generate')return route.fallback();
  sent.push(body);return route.fulfill({status:422,json:{error:'PRO_GENERATION_FAILED'}});
 });
 await page.goto('/?view=cases');await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
 await page.getByRole('combobox',{name:'تعداد منو',exact:true}).click();await page.getByRole('option',{name:'۱',exact:true}).click();
 await page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true}).click();
 await expect(page.locator('.pro-generation-feedback').getByRole('alert')).toBeVisible();
 await expect(page.getByRole('button',{name:'ساخت با ۱ منو برای هر وعده',exact:true})).toHaveCount(0);
 expect(sent).toHaveLength(1);expect(sent[0].count).toBe(1);
 await expect(page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true})).toBeEnabled();
});


test('selected meal structure reaches the generated, saved and printed Pro plan', async ({ page }) => {
 const state=await setup(page); await page.goto('/?view=cases'); await fillNew(page);
 await page.getByRole('button',{name:'ذخیره اطلاعات پرونده',exact:true}).click();
 await expect(page.getByText('اطلاعات پرونده ذخیره شد.',{exact:true})).toBeVisible();
 const count=page.getByRole('combobox',{name:'تعداد وعده‌های عادی'});
 await count.click();
 await page.getByRole('option',{name:'۳',exact:true}).click();
 await page.getByRole('combobox',{name:'تعداد منو',exact:true}).click();
 await page.getByRole('option',{name:'۱',exact:true}).click();
 await page.getByRole('checkbox',{name:'وعدهٔ جداگانه پس از تمرین'}).uncheck();
 const sent=page.waitForRequest(request=>request.url().endsWith('/api/pro-plan') && request.method()==='POST' && request.postDataJSON().action==='generate');
 await page.getByRole('button',{name:'تولید و پیش‌نمایش برنامه',exact:true}).click();
 expect((await sent).postDataJSON().mealSettings).toEqual({regularMeals:3,includePostWorkout:false});
 await expect(page.locator('.pro-plan-preview')).toBeVisible();
 await page.getByRole('button',{name:'ذخیره این برنامه',exact:true}).click();
 await expect.poll(()=>state.plans.length).toBe(1);
 for(const day of state.plans[0].plan.days)expect(day.slots.map(s=>s.slot)).toEqual(['breakfast','lunch','dinner']);
 const popupEvent=page.waitForEvent('popup');
 await page.getByRole('button',{name:'خروجی PDF / چاپ',exact:true}).click();
 const popup=await popupEvent;
 await expect(popup.locator('.meal-table')).toHaveCount(state.plans[0].plan.days.length*3);
 await popup.close();
});

test('expiry is visible and links to the subscription page', async ({page}) => {
  await setup(page, {existing:true});
  const now = new Date('2026-12-07T12:00:00Z');
  await page.clock.setFixedTime(new Date('2026-11-27T12:00:00Z'));
  await page.route('**/rest/v1/rpc/pro_workspace_status', route => route.fulfill({json:{
    can_write:false,source:'admin',expires_at:'2026-12-06T12:00:00Z',case_limit:200,case_count:1,
    modules:{nutrition:true,training:true,body:true},
  }}));
  await page.goto('/?view=cases');
  const notice=page.getByRole('complementary',{name:'وضعیت اشتراک'});
  await expect(notice).toContainText('۹ روز تا پایان اشتراک فضای کاری');
  await page.clock.setFixedTime(now);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(notice).toContainText('اشتراک فضای کاری به پایان رسیده');
  await notice.getByRole('button',{name:'مدیریت اشتراک'}).click();
  await expect(page.getByRole('heading',{name:'اشتراک و ظرفیت',exact:true})).toBeVisible();
});

test('intake tab changes do not scroll the page', async ({page}) => {
  await setup(page, {existing:true});
  await page.goto('/?view=cases');
  await page.getByRole('button',{name:'بازکردن پرونده',exact:true}).click();
  const tab=page.getByRole('tab',{name:/ترجیحات غذایی/});
  await tab.click({trial:true});
  const before=await page.evaluate(()=>window.scrollY);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected','true');
  await expect(page.getByText('حساسیت غذایی',{exact:true})).toBeAttached();
  expect(await page.evaluate(()=>window.scrollY)).toBe(before);
});

test('background workspace refresh keeps the overview visible and shows a toast on failure', async ({page}) => {
  await setup(page, {existing:true});
  await page.clock.setFixedTime(new Date('2026-12-07T12:00:00Z'));
  await page.goto('/');
  await expect(page.getByText('مراجعان اخیر',{exact:true})).toBeVisible();
  await expect(page.getByText('در حال دریافت فضای کاری…',{exact:true})).toHaveCount(0);
  const workspaceReads: string[] = [];
  page.on('request', request => {
    if (/\/rest\/v1\/(pro_organizations|pro_memberships|rpc\/pro_specialist_profile)(\?|$)/.test(request.url())) workspaceReads.push(request.url());
  });
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/rest/v1/rpc/pro_pilot_status', async route => {
    await pending;
    await route.fulfill({status:503,json:{message:'PRO_CONNECTION_ERROR'}});
  });
  await page.clock.setFixedTime(new Date('2026-12-07T12:00:05Z'));
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('مراجعان اخیر',{exact:true})).toBeVisible();
  await expect(page.getByText('در حال دریافت فضای کاری…',{exact:true})).toHaveCount(0);
  release();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(workspaceReads).toEqual([]);
  await page.getByRole('button',{name:'بستن پیام خطا'}).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
