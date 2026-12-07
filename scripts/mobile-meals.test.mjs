import assert from 'node:assert/strict';
import {installTestNutritionCatalog} from './setup-test-nutrition-catalog.mjs';
import {generateDailyMealPlan,getProfessionalMealOptions,getSwapOptionsForMeal,isPracticalMeal,rebalanceMemberDay} from '../src/utils/mealPlanEngine.ts';
import {calculateMacros} from '../src/utils/nutritionHelpers.ts';
import { memberMealAlternatives } from '../src/utils/changeMemberMeal.ts';
const catalog=installTestNutritionCatalog();
assert(!catalog.foods.some(f=>f.id==='medjool_date'));
assert(catalog.foods.find(f=>f.id==='dates_small').gramsPerUnit<10);
let total=0;
for(const kcal of [1400,1800,2399,2800])for(const budget of ['economic','balanced','performance'])for(const workout of [false,true]) {
 const targets=calculateMacros(kcal,85,'weight_loss',178);
 const plan=generateDailyMealPlan(targets,85,{vegetarianStatus:'none',allergies:[]},workout,'2026-09-23',{proteinBudgetPreference:budget});
 assert.equal(plan.meals.length,workout?7:6);assert.deepEqual(plan.targets,targets);
 const breakfast=plan.meals.find(m=>m.slot==='breakfast');assert(isPracticalMeal('breakfast',breakfast.components));
 for(let i=0;i<breakfast.components.length;i++)for(const option of getSwapOptionsForMeal(breakfast,i,{vegetarianStatus:'none',allergies:[]}))if(option.isEquivalent)assert(isPracticalMeal('breakfast',option.updatedMeal.components));
 if(workout){const post=plan.meals.find(m=>m.slot==='post_workout');assert(post.totalKcal<=300);assert(post.totalProtein>=20);assert.equal(post.templateId,budget==='performance'?'pw_whey_water':'pw_chicken_potato');assert.equal(post.components[0].units,budget==='performance'?1:.75);
  const frozen={...post,consumed:true};const next=generateDailyMealPlan(targets,85,{vegetarianStatus:'none',allergies:[]},false,'next',{proteinBudgetPreference:budget,lockedMeals:[frozen]});assert.deepEqual(next.meals.find(m=>m.slot==='post_workout'),frozen);
 }
 total++;
}
for(const prefs of [{vegetarianStatus:'vegan',allergies:[]},{vegetarianStatus:'none',allergies:['dairy']},{vegetarianStatus:'none',allergies:['dairy','soy','tree_nut','peanut','gluten']}]){
 const plan=generateDailyMealPlan(calculateMacros(1800,85,'weight_loss',178),85,prefs,true,'restricted',{proteinBudgetPreference:'performance'});
 for(const m of plan.meals)for(const c of m.components){assert(!c.foodItem.allergyFlags.some(a=>prefs.allergies.includes(a)));assert(!c.foodItem.excludedForVegetarian.includes(prefs.vegetarianStatus));}
}
console.log(`✅ ${total} rest/workout/budget plans; breakfast+swap caps, fixed small recovery meals, unchanged targets, consumed preservation, diet/allergy alternatives`);


// A composite recipe scales as a whole and goes through the normal menu gates.
const omnivore = { vegetarianStatus: 'none', allergies: [] };
const noIntake = { skippedSlots: [], extraMeals: [] };
const pastaId = 'ln_whole_wheat_beef_pasta';
const pilot = generateDailyMealPlan(calculateMacros(2050, 85, 'weight_loss', 178), 85, omnivore, false, 'verified-pasta');
const lunchIndex = pilot.meals.findIndex(m => m.slot === 'lunch');
const lunch = pilot.meals[lunchIndex];
const pasta = getProfessionalMealOptions(lunch, omnivore, false).find(m => m.templateId === pastaId);
assert(pasta);
assert.equal(pasta.components.length, 1);
assert.equal(pasta.components[0].grams, pasta.components[0].units * 200);
assert.equal(pasta.totalKcal, Math.round(pasta.components[0].units * 270));
assert(pasta.components[0].grams >= 200 && pasta.components[0].grams <= 400);
assert.deepEqual(getSwapOptionsForMeal(pasta, 0, omnivore), []);
assert(rebalanceMemberDay(pilot, lunchIndex, pasta, omnivore, noIntake, true));
for (const prefs of [
  { ...omnivore, allergies: ['gluten'] },
  ...['vegan', 'lacto_ovo', 'pescatarian', 'raw'].map(vegetarianStatus => ({ ...omnivore, vegetarianStatus })),
]) {
  assert(!getProfessionalMealOptions(lunch, prefs, false).some(m => m.templateId === pastaId));
}

const curryId = 'ln_chicken_curry_brown_rice';
const curry = getProfessionalMealOptions(lunch, omnivore, false).find(m => m.templateId === curryId);
assert(curry);
assert(curry.components[0].grams >= 285 && curry.components[0].grams <= 475);
assert.equal(curry.totalKcal, Math.round(curry.components[0].units * 220.32));
// Use a deliberately tight target so this gate remains covered when curation changes the pilot menus.
const tightDay = {...pilot, targets: {...pilot.targets, fatGrams: 10}};
assert.equal(rebalanceMemberDay(tightDay, lunchIndex, curry, omnivore, noIntake, true), null);

const curryDay = generateDailyMealPlan(calculateMacros(2200, 85, 'weight_loss', 178), 85, omnivore, false, 'verified-curry-1');
const curryLunchIndex = curryDay.meals.findIndex(m => m.slot === 'lunch');
assert.notEqual(curryDay.meals[curryLunchIndex].templateId, curryId);
const curryAlternative = memberMealAlternatives(curryDay, curryLunchIndex, omnivore).find(m => m.templateId === curryId);
assert(curryAlternative);
const updatedCurryDay = rebalanceMemberDay(curryDay, curryLunchIndex, curryAlternative, omnivore, noIntake, true);
assert(updatedCurryDay);
assert.equal(updatedCurryDay.meals[curryLunchIndex].templateId, curryId);
assert.deepEqual(updatedCurryDay.meals.filter(m => m.slot !== 'lunch'), curryDay.meals.filter(m => m.slot !== 'lunch'));

for (const prefs of [{ ...omnivore, allergies: ['dairy'] }, { ...omnivore, allergies: ['celery'] }, { ...omnivore, vegetarianStatus: 'lacto_ovo' }]) {
  assert(!getProfessionalMealOptions(lunch, prefs, false).some(m => m.templateId === curryId));
}

const celeryFree = { ...omnivore, allergies: ['celery'] };
const planWithCurry = { ...pilot, meals: pilot.meals.map((meal, index) => index === lunchIndex ? curry : meal) };
assert(!memberMealAlternatives(planWithCurry, lunchIndex, celeryFree).some(m => m.templateId === curryId));
for (let seed = 0; seed < 8; seed++) {
  const plan = generateDailyMealPlan(pilot.targets, 85, celeryFree, false, `celery-free-${seed}`);
  assert(plan.meals.every(meal => meal.components.every(c => !c.foodItem.allergyFlags.includes('celery'))));
}
