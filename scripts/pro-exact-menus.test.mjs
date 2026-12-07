import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {installTestNutritionCatalog} from './setup-test-nutrition-catalog.mjs';
import {emptyRealIntake,generatePrintedPlan,menuCombinationsFeasible,menuIdentity,ProMenuCountError,selectProfessionalMenus} from '../src/professional/menuPlan.ts';
import {DEFAULT_PROTEIN_ENGINE_POLICY as policy} from '../src/utils/proteinPolicy.ts';
import {isMealSnapshot} from '../src/utils/mealValidation.ts';
import {createMealPlanEngine,isPracticalMeal} from '../src/utils/mealPlanEngine.ts';
import {fromPrintedPlan,sectionMenus,validateAuthored} from '../src/professional/studioModel.ts';
import {authoredHtml} from '../src/professional/authoredPlan.ts';
import {printedPlanHtml} from '../src/professional/printPlan.ts';
import {nutritionMealSections,nutritionTargetRows} from '../src/professional/nutritionPresentation.ts';
import {describeProfessionalRecipe,professionalRecipeAllowed} from '../src/utils/professionalMenuPolicy.ts';
import {exhaustiveMenuSearch} from '../src/utils/exhaustiveMenuSearch.ts';
const catalog=installTestNutritionCatalog();
const templates=new Map(catalog.mealTemplates.map(template=>[template.id,template]));
const base={...emptyRealIntake(),display_name:'Synthetic exact-menu case',birth_date:'1992-04-23',weight_kg:75,height_cm:165,safety_confirmed:true};
const profiles=[
 ['low-energy',{}],
 ['male',{gender:'male',pregnancy_status:'not_applicable',height_cm:180,weight_kg:85,activity_level:'moderate'}],
 ['training',{gender:'male',pregnancy_status:'not_applicable',weight_kg:125,height_cm:178,protein_budget:'performance',workout_days:3,training_type:'resistance'}],
 ['dairy-free',{allergies:['dairy']}],
 ['vegan',{vegetarian_status:'vegan',weight_kg:85,activity_level:'moderate'}],
 ['vegan-low-energy',{vegetarian_status:'vegan'},4],
 ['gluten-free',{allergies:['gluten']}],
 ['gain',{goal:'weight_gain',weight_kg:55,activity_level:'active'}],
];
let plans=0,menus=0,combinations=0,maxMs=0;let sample;
for(const [name,patch,maxMenus=5] of profiles)for(let count=1;count<=maxMenus;count++){
 const intake={...base,...patch},started=performance.now();
 const plan=generatePrintedPlan(intake,1,count,policy,'2026-11-10');maxMs=Math.max(maxMs,performance.now()-started);plans++;
 assert.equal(plan.requested_menus,count);assert.equal(plan.days.length,intake.workout_days?2:1);
 for(const day of plan.days){
  assert(menuCombinationsFeasible(day.slots,day.targets),name+' worst-case envelope');
  for(const slot of day.slots){
   assert.equal(slot.options.length,count,name+' exact count');assert.equal(new Set(slot.options.map(menuIdentity)).size,count,name+' distinct compositions');
   assert.equal(new Set(slot.options.map(m=>m.templateId)).size,count,name+' stable distinct IDs');
   for(const meal of slot.options){
    menus++;assert(isMealSnapshot(meal,slot.slot));assert(isPracticalMeal(slot.slot,meal.components));
    assert(professionalRecipeAllowed(meal.components.map(c=>c.foodItem)),name+' compatible recipe');
     const original=templates.get(meal.templateId.split('~')[0]);assert(original);
     assert(!(day.workout ? original.isRestDayOnly : original.isWorkoutDayOnly),name+' respects catalog day restrictions');
    for(const [index,c] of meal.components.entries()){
     assert.notEqual(c.foodItem.id,'mixed_nuts','Retired mixed nuts must not appear in newly generated options');
     assert(!c.foodItem.allergyFlags.some(a=>intake.allergies.includes(a)));assert(!c.foodItem.excludedForVegetarian.includes(intake.vegetarian_status));
     const rule=catalog.portionRules[c.foodItem.id];assert(c.units>=rule.minUnits-1e-6&&c.units<=rule.hardMaxUnits+1e-6,name+' hard serving bounds');
     const fixed=original.slots[index];if(fixed&&!fixed.dynamicUnits&&fixed.primaryFoodItemId===c.foodItem.id)assert.equal(c.units,fixed.fixedUnits??1,'Original fixed components remain fixed');
     // Gram prescriptions have a finer Pro grid; household/countable portions retain their original grid.
     const household=Math.abs((c.units-rule.minUnits)/rule.step-Math.round((c.units-rule.minUnits)/rule.step))<1e-5;
     const grams=c.foodItem.unitLabel.trim()==='گرم'&&c.grams%5===0;
     if(!fixed||fixed.dynamicUnits||fixed.primaryFoodItemId!==c.foodItem.id)assert(household||grams,name+' portion precision');
    }
   }
  }
  if(count===5&&(name==='low-energy'||name==='training')){
   const totals=[0,0,0,0],keys=['totalKcal','totalProtein','totalCarbs','totalFat'],t=[day.targets.targetCalories,day.targets.proteinGrams,day.targets.carbGrams,day.targets.fatGrams];
   const visit=index=>{if(index===day.slots.length){combinations++;const close=totals.slice(1).every((v,i)=>v>=t[i+1]*.97-1e-5&&v<=t[i+1]*1.03+1e-5);totals.forEach((v,i)=>assert(v>=t[i]*(i===0?(close?.94:.95):.9)-1e-5&&v<=t[i]*(i===0?1.03:1.1)+1e-5));return;}for(const m of day.slots[index].options){keys.forEach((k,i)=>totals[i]+=m[k]);visit(index+1);keys.forEach((k,i)=>totals[i]-=m[k]);}};
   visit(0);
  }
 }
 const authored=fromPrintedPlan(plan);assert.equal(validateAuthored(authored,'nutrition'),'');assert(authored.sections.every(s=>sectionMenus(s).length===count));
 assert(authoredHtml(authored,base.display_name,'nutrition','https://example.com').includes('منو'));
 if(name==='low-energy'&&count===5)sample=plan;
}
// The restricted low-energy catalog can run out of search budget for five.
// A future solver may find an exact result, but it may never return four silently.
try {
 const constrained=generatePrintedPlan({...base,vegetarian_status:'vegan'},1,5,policy,'2026-11-10');
 assert(constrained.days.every(day=>menuCombinationsFeasible(day.slots,day.targets)&&day.slots.every(slot=>
  slot.options.length===5&&new Set(slot.options.map(menuIdentity)).size===5&&slot.options.every(meal=>isPracticalMeal(slot.slot,meal.components)))));
} catch(error) {
 assert(error instanceof ProMenuCountError && error.requested===5 && error.reason==='search-limit');
}
const sparse={generateDailyMealPlan(){return{meals:sample.days[0].slots.map(s=>s.options[0])};},getProfessionalMealOptions(){return[];}};
assert.throws(()=>generatePrintedPlan(base,1,5,policy,'2026-11-10','',sparse),ProMenuCountError,'A genuinely sparse engine cannot invent or repeat recipes');
assert.throws(()=>generatePrintedPlan({...base,allergies:['egg']},1,5,policy,'2026-11-10'),'Unassessed legacy allergen data must fail closed');
const repeat=generatePrintedPlan(base,1,5,policy,'2026-11-10');assert.deepEqual(repeat.days,sample.days,'Deterministic solve');

// Same printed targets as the four-menu PDF regression, with synthetic intake.
const pdfIntake={...base,gender:'male',pregnancy_status:'not_applicable',
  birth_date:'2003-01-15',height_cm:178,weight_kg:122.9,activity_level:'lightly_active',
  protein_budget:'balanced',workout_days:3,training_type:'resistance'};
const pdfCase=generatePrintedPlan(pdfIntake,1,4,policy,'2026-11-12');
for (const day of pdfCase.days) {
  const {targetCalories,proteinGrams,carbGrams,fatGrams}=day.targets;
  assert.deepEqual([targetCalories,proteinGrams,carbGrams,fatGrams],[2302,174,258,64]);
  assert(menuCombinationsFeasible(day.slots,day.targets));
  assert(day.slots.every(s=>s.options.length===4 && new Set(s.options.map(menuIdentity)).size===4));
  const snack=day.slots.find(s=>s.slot==='morning_snack');
  assert(snack.options.some(m=>!describeProfessionalRecipe(m).usesPowder),'A morning snack without protein powder is available');
}
const postWorkout=pdfCase.days[1].slots.find(s=>s.slot==='post_workout');
assert(postWorkout.options.every(meal=>meal.components.every(c=>!['lean_beef','ground_beef_lean','grilled_fish'].includes(c.foodItem.id))),
  'Automatic recovery meals do not use general lunch and dinner proteins');
assert(new Set(postWorkout.options.map(m=>describeProfessionalRecipe(m).primaryProtein).filter(Boolean)).size>=2,
  'Post-workout alternatives vary the whole-food protein');

const day=pdfCase.days[0];
// Independent small Cartesian reference for the bounded menu frontier.
const tiny=day.slots.slice(0,2).map(slot=>({...slot,options:slot.options.slice(0,2)}));
const [left,right]=tiny.map(slot=>slot.options);
const targetFor=(first,second)=>({
 targetCalories:first.totalKcal+second.totalKcal, proteinGrams:first.totalProtein+second.totalProtein,
 carbGrams:first.totalCarbs+second.totalCarbs, fatGrams:first.totalFat+second.totalFat,
});
const choose=(slot,meal)=>({...slot,options:[meal]});
for (const target of [...left.flatMap(a=>right.map(b=>targetFor(a,b))), {...targetFor(left[0],right[0]),targetCalories:10000}]) {
 const combinations=left.flatMap(a=>right.map(b=>[choose(tiny[0],a),choose(tiny[1],b)]));
 const expected=combinations.find(choices=>menuCombinationsFeasible(choices,target));
 const search=exhaustiveMenuSearch(tiny,target,1,20);
 assert.equal(search.kind,expected?'found':'pool-infeasible');
 if(expected)assert.deepEqual(search.slots,expected);
 assert.equal(Boolean(selectProfessionalMenus(tiny,target,1)),Boolean(expected));
}
assert.equal(exhaustiveMenuSearch(tiny,targetFor(left[0],right[0]),1,1).kind,'search-limit');
assert.equal(exhaustiveMenuSearch(tiny,targetFor(left[0],right[0]),3,1).kind,'pool-infeasible');
const exactPairs=day.slots.map(slot=>({...slot,options:slot.options.slice(0,2)}));
assert.deepEqual(exhaustiveMenuSearch(exactPairs,day.targets,2),{kind:'found',slots:exactPairs});
const first=day.slots[0].options[0];
const alias=structuredClone(first);
alias.components.reverse().forEach((component,index)=>{
  component.foodItem.id='alias-'+index;
  component.foodItem.name=' '+component.foodItem.name.replaceAll('ی','ي').replaceAll('ک','ك')+' ';
});
assert.equal(menuIdentity(first),menuIdentity(alias),'Equivalent printed ingredients have one identity');
assert.equal(selectProfessionalMenus([{...day.slots[0],options:[first,alias]},...day.slots.slice(1)],day.targets,2),null);
const aliasedRepair=[{...day.slots[0],options:[first,alias,...day.slots[0].options.slice(2)]},...day.slots.slice(1)];
assert(menuCombinationsFeasible(aliasedRepair,day.targets));
const overBudget=day.slots.map(s=>({...s,options:s.options.map(m=>({...m,totalKcal:m.totalKcal+100}))}));
let repairCalls=0;
assert.equal(selectProfessionalMenus(overBudget,day.targets,4,()=>{repairCalls++;return aliasedRepair;}),null);
assert(repairCalls>0,'Even a macro-feasible repair cannot return duplicate menus');

const pdfHtml=printedPlanHtml(pdfCase,'https://example.com');
const withReference=structuredClone(pdfCase);
for (const meal of withReference.days[0].slots[0].options) {
  const item=meal.components[0].foodItem;
  item.reference={name:'<source>',url:'https://example.com/recipe',recipe:{version:'synthetic-v1',batch:{cookedGrams:1000,servings:5}}};
  item.name='Synthetic reference';
}
const referencedHtml=printedPlanHtml(withReference,'https://example.com');
assert.equal((referencedHtml.match(/synthetic-v1/g)||[]).length,1,'Repeated recipe references appear once in print');
assert(referencedHtml.includes('&lt;source&gt;')&&!referencedHtml.includes('<source>'));
assert(!pdfHtml.includes('مرجع دستورهای پخت'),'Legacy plans print without source placeholders');
const sections=nutritionMealSections(pdfCase);
assert.equal(sections.length,7);
assert(sections.filter(section=>section.groups.some(group=>!group.label)).length>=2,'Compatible routine meals are still shared across both valid days');
assert.equal(sections.find(section=>section.slot==='post_workout').groups[0].label,'فقط روزهای تمرین');
assert.equal(nutritionTargetRows(pdfCase.days).length,1);
assert.equal((pdfHtml.match(/class="meal-table"/g)||[]).length,7);
assert.equal((pdfHtml.match(/scope="row"/g)||[]).length,sections.flatMap(s=>s.groups).reduce((sum,g)=>sum+g.options.length,0));
assert(pdfHtml.includes('قاشق غذاخوری')&&pdfHtml.includes('وزن پخته'));

const restrictedCatalog=structuredClone(catalog);
const restOnlyId=pdfCase.days[1].slots[0].options[0].templateId.split('~')[0];
assert(templates.has(restOnlyId));
restrictedCatalog.mealTemplates.find(t=>t.id===restOnlyId).isRestDayOnly=true;
const restricted=generatePrintedPlan(pdfIntake,1,4,policy,'2026-11-12','',createMealPlanEngine(restrictedCatalog));
assert(restricted.days[1].slots.every(s=>s.options.every(m=>m.templateId.split('~')[0]!==restOnlyId)),
  'Rest-only recipes cannot enter a workout menu group through the base plan or shared menus');

const oldSnapshot=JSON.parse(JSON.stringify(pdfCase));
const breakfast=oldSnapshot.days[1].slots.find(slot=>slot.slot==='breakfast');
breakfast.options[0].components[0].grams+=5;
assert.deepEqual(nutritionMealSections(oldSnapshot).find(s=>s.slot==='breakfast').groups.map(g=>[g.label,g.options.length]),
  [['روزهای استراحت',4],['روزهای تمرین',4]],'Different prescribed portions remain visible for their respective day');
console.log(`PASS exact Pro menus: ${plans} profiles/counts, ${menus} menus, ${combinations} independent combinations; allergens/diets, fixed/min/max servings, 5 g precision, snapshots/IDs/arithmetic, authoring/PDF and sparse-catalog rejection; slowest ${Math.round(maxMs)} ms`);
