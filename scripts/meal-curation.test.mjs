import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { buildNutritionCatalog } from '../src/utils/nutritionCatalog.ts';
import { createMealPlanEngine, isPracticalMeal } from '../src/utils/mealPlanEngine.ts';
import { breadExchangeNote, breadPalmMeasure } from '../src/utils/breadPortions.ts';
import { calculateMacros } from '../src/utils/nutritionHelpers.ts';

const db = new PGlite();
const sql = path => readFile(new URL(`../supabase/${path}`, import.meta.url), 'utf8');
try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create schema pro_private;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select null::uuid$$;`);
  await db.exec((await sql('schema.sql')).replace('create extension if not exists "uuid-ossp";', ''));
  await db.exec(await sql('seed_nutrition_catalog.sql'));
  await db.exec(await sql('migrations/20260923_020_mobile_meal_catalog.sql'));
  await db.exec(await sql("migrations/20261105094021_047_egg_sesame_allergen_safety.sql"));
  await db.exec(await sql('migrations/20261207120000_064_pro_meal_curation.sql'));
  const rows = table => db.query(`select * from public.${table}`).then(result => result.rows);
  await db.exec(await sql('migrations/20261207134000_065_pro_service_and_meal_options.sql'));
  const schemaVersion = async () => (await db.query('select public.pro_service_schema_version() as version')).rows[0].version;
  assert.equal(await schemaVersion(), '20261207134000');
  await db.exec("create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text); insert into supabase_migrations.schema_migrations values ('20261208000000')");
  assert.equal(await schemaVersion(), '20261208000000');
  const foodRows = await rows('food_items');
  assert.equal(foodRows.find(food => food.id === 'mixed_nuts').is_active, false);
  const catalog = buildNutritionCatalog({foodRows, substituteRows:await rows('food_substitutes'),
    templateRows:await rows('meal_templates'), slotRows:await rows('meal_template_slots')});
  const eggPotato = catalog.mealTemplates.find(template => template.id === 'pw_eggs_potato');
  assert(eggPotato.isWorkoutDayOnly);
  assert.deepEqual(eggPotato.slots.map(slot => [slot.primaryFoodItemId, slot.fixedUnits]), [['egg_whole',2],['boiled_potato',1]]);
  assert.equal(catalog.mealTemplates.find(template => template.id === 'dn_eggs_potato_salad').slot, 'dinner');
  const engine = createMealPlanEngine(catalog);
  const preferences = {vegetarianStatus:'none', allergies:[]};
  const targets = calculateMacros(2150, 85, 'weight_loss', 178);
  const plan = engine.generateDailyMealPlan(targets, 85, preferences, true, '2026-12-07');
  const post = plan.meals.find(meal => meal.slot === 'post_workout');
  assert(engine.getProfessionalMealOptions(post, preferences, true).some(meal => meal.templateId === eggPotato.id));
  assert(!engine.getProfessionalMealOptions(post, {...preferences,allergies:['egg']}, true).some(meal => meal.templateId === eggPotato.id));
  assert(engine.getProfessionalMealOptions(post, preferences, true).every(meal => meal.components.every(c=>
    !['ground_beef_lean','lean_beef','grilled_fish'].includes(c.foodItem.id))));
  const economic = engine.generateDailyMealPlan(targets, 85, preferences, true, '2026-12-07', {proteinBudgetPreference:'economic'});
  assert.equal(economic.meals.find(meal=>meal.slot==='post_workout').templateId, eggPotato.id);

  const meal = (slot, ...ids) => isPracticalMeal(slot, ids.map(id => ({foodItem:catalog.foods.find(food => food.id === id),grams:30,kcal:70,units:1})));
  assert(!meal('breakfast','whole_grain_toast','low_fat_milk','walnut','fresh_cucumber_tomato'));
  assert(!meal('afternoon_snack','low_fat_cheese','apple'));
  assert(!meal('morning_snack','low_fat_yogurt','oats_dry'));
  assert(!meal('morning_snack','low_fat_cheese','oats_dry'));
  assert(meal('morning_snack','oats_dry','low_fat_milk','banana'));
  assert.match(breadPalmMeasure({foodItem:{id:'sangak_bread'},grams:60}), /۲ کف دست/);
  assert.match(breadExchangeNote, /۲۱ گرم نان سنگک.*۲۴ گرم نان بربری/);
  console.log('Meal curation migration, Pro menu eligibility and bread portions passed');
} finally { await db.close(); }
