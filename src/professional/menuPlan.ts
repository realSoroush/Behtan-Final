import type { MealExperienceContext } from '../utils/mealExperience.ts';
import {professionalMenusFeasible} from '../utils/professionalMenuEnvelope.ts';
import { exhaustiveMenuSearch } from '../utils/exhaustiveMenuSearch.ts';
import {
  describeProfessionalRecipe,
  professionalMenuIdentity as menuIdentity,
  professionalMenuVarietyPenalty,
  professionalRecipeAllowed,
  rankProfessionalRecipeAddition,
} from '../utils/professionalMenuPolicy.ts';
import type {
  MacroTargets,
  Meal,
  MealSlot,
  ProteinEnginePolicy,
} from "@/types";
import {
  canUseProfessionalMeal,
  generateDailyMealPlan,
  getProfessionalMealOptions,
  MealPlanFeasibilityError,
  rebalanceProfessionalMenus,
  type MealPlanEngine,
} from "../utils/mealPlanEngine.ts";
import {
  calculateFullNutritionPlanWithTrace,
  type NutritionCalculationTrace,
} from "../utils/nutritionHelpers.ts";
import { proNutritionDraftAllowed, type CaseIntake } from "./intake.ts";
export interface RealIntake extends CaseIntake {
  display_name: string;
  phone: string;
  /** Specialist record only; never an engine allergen filter. */
  custom_allergy_notes?: string;
}
export interface MenuDay {
  workout: boolean;
  targets: MacroTargets;
  trace: NutritionCalculationTrace;
  slots: { slot: MealSlot; label: string; options: Meal[] }[];
}
export interface PrintedPlan {
  meal_settings?: import('../utils/mealSettings.ts').MealSettings;
  menu_contract?:'exact-v2';
  catalog_revision?: string;
  version: 1;
  created_at: string;
  date: string;
  display_name: string;
  intake_revision: number;
  requested_menus: number;
  notes: string;
  days: MenuDay[];
}
export { emptyRealIntake } from './emptyRealIntake.ts';
const fields = ["totalKcal", "totalProtein", "totalCarbs", "totalFat"] as const;
/** Bounds cover EVERY independent combination of the printed options. */
export function menuCombinationsFeasible(
  slots: MenuDay["slots"],
  t: MacroTargets,
): boolean {
  return professionalMenusFeasible(slots,t);
}
export { menuIdentity };

function hasExactMenus(slots: MenuDay['slots'], pools: MenuDay['slots'], count: number): boolean {
  return slots.length === pools.length && slots.every((slot, index) =>
    slot.slot === pools[index].slot && slot.options.length === count &&
    new Set(slot.options.map(menuIdentity)).size === count &&
    new Set(slot.options.map(meal => meal.templateId)).size === count &&
    slot.options.every(meal => meal.slot === slot.slot && professionalRecipeAllowed(meal.components.map(c => c.foodItem))),
  );
}
export class ProMenuCountError extends Error {
  requested:number;
  shortages:{slot:MealSlot;label:string;available:number}[];
  readonly reason: 'pool-infeasible' | 'search-limit';
  constructor(requested:number,shortages:{slot:MealSlot;label:string;available:number}[], reason: 'pool-infeasible' | 'search-limit' = 'pool-infeasible') {
    super('PRO_MENU_COUNT_UNAVAILABLE');this.requested=requested;this.shortages=shortages;
    this.reason = reason;
  }
}
/** Select whole option groups together. Greedy per-slot appends can exhaust
 * the day's tolerance before later slots receive their requested options. */
export function selectProfessionalMenus(pools:MenuDay['slots'],targets:MacroTargets,count:number, repair?:(slots:MenuDay['slots'])=>MenuDay['slots']|null, checkDeadline?:()=>void):MenuDay['slots']|null {
  const daily=[targets.targetCalories,targets.proteinGrams,targets.carbGrams,targets.fatGrams];
  const vector=(meal:Meal)=>fields.map(f=>meal[f]);
  const bounds=(meals:Meal[])=>({min:fields.map(f=>Math.min(...meals.map(m=>m[f]))),max:fields.map(f=>Math.max(...meals.map(m=>m[f])))});
  const groups=pools.map(pool=>{
    checkDeadline?.();
    const byRecipe = new Map<string, Meal>();
    for (const meal of pool.options) {
      const identity = menuIdentity(meal);
      if (!byRecipe.has(identity) && professionalRecipeAllowed(meal.components.map(c => c.foodItem))) byRecipe.set(identity, meal);
    }
    const choices = [...byRecipe.values()];
    const identities = new Map([...byRecipe].map(([id, meal]) => [meal, id]));
    const recipes = new Map(choices.map(meal => [meal, describeProfessionalRecipe(meal)]));
    const vectors = new Map(choices.map(meal => [meal, vector(meal)]));
    const anchorVector = pool.options[0] && vector(pool.options[0]);
    const variety = (meals: Meal[]) => professionalMenuVarietyPenalty(meals.map(meal => recipes.get(meal)!), pool.slot);
    const found=new Map<string,{meals:Meal[];min:number[];max:number[];variety:number}>();
    const addGroup = (meals: Meal[]) => {
      const key = JSON.stringify(meals.map(meal => identities.get(meal)!).sort());
      if (!found.has(key)) found.set(key, { meals, ...bounds(meals), variety: variety(meals) });
    };
    for(const anchor of choices.slice(0,80)) {
      checkDeadline?.();
      const meals=[anchor];
      while(meals.length<count) {
        let best:Meal|undefined,score=Infinity;
        const current = bounds(meals);
        const rankAddition = rankProfessionalRecipeAddition(meals.map(meal => recipes.get(meal)!), pool.slot);
        for(const candidate of choices) {
          if(meals.includes(candidate))continue;
          const candidateVector = vectors.get(candidate)!;
          const cost = current.min.reduce((sum, min, i) => {
            const value = candidateVector[i];
            return sum + (Math.max(current.max[i], value) - Math.min(min, value)) / daily[i];
          }, rankAddition(recipes.get(candidate)!));
          if(cost<score){score=cost;best=candidate;}
        }
        if(!best)break;meals.push(best);
      }
      if(meals.length===count)addGroup(meals);
    }
    if(choices.length<=12){
      const visit=(start:number,meals:Meal[])=>{
        if(meals.length===count){addGroup(meals);return;}
        for(let i=start;i<=choices.length-(count-meals.length);i++)visit(i+1,[...meals,choices[i]]);
      };
      visit(0,[]);
    }
    return [...found.values()].map(group => ({
      ...group,
      cost: group.min.reduce((n,v,i)=>n+(group.max[i]-v)/daily[i]+.1*Math.abs((group.max[i]+v)/2-anchorVector[i])/daily[i],group.variety),
    })).sort((a, b) => a.cost - b.cost).slice(0, 120);
  });
  if(groups.some(g=>!g.length))return null;
  type State={chosen:number[];min:number[];max:number[];score:number;variety:number};
  const minTarget=daily.map((value,i)=>value*(i===0?.94:.9));
  const maxTarget=daily.map((value,i)=>value*(i===0?1.03:1.1));
  const maxSpread=daily.map((value,i)=>value*(i===0?.09:.20)+1e-6);
  let beam:State[]=[{chosen:[],min:[0,0,0,0],max:[0,0,0,0],score:0,variety:0}];
  // Retain bounds only for candidates that enter the beam.
  const min=[0,0,0,0],max=[0,0,0,0];
  for(let slot=0;slot<groups.length;slot++) {
    checkDeadline?.();
    const rest=pools.slice(slot+1).map(p=>vector(p.options[0]));
    const reference=fields.map((_,i)=>rest.reduce((s,v)=>s+v[i],0));
    const next:State[]=[];
    let cutoff = Infinity;
    for(const state of beam)for(const [index,group] of groups[slot].entries()) {
      for(let i=0;i<daily.length;i++) {
        min[i]=state.min[i]+group.min[i];
        max[i]=state.max[i]+group.max[i];
      }
      if(!repair && min.some((value,i)=>max[i]-value>maxSpread[i]))continue;
      const variety = state.variety + group.variety;
      let score=variety;
      for(let i=0;i<daily.length;i++) {
        const below=Math.max(0,minTarget[i]-min[i]-reference[i]);
        const above=Math.max(0,max[i]+reference[i]-maxTarget[i]);
        const offset=Math.abs((max[i]+min[i])/2+reference[i]-daily[i]);
        score=score+.2*(max[i]-min[i])/daily[i]+20*(below+above)/daily[i]+offset/daily[i];
      }
      // Ties retain the earlier state under the existing stable sort.
      if (score >= cutoff) continue;
      next.push({chosen:[...state.chosen,index],min:[...min],max:[...max],score,variety});
      if (next.length >= 5000) {
        next.sort((a, b) => a.score - b.score);
        next.length = 2500;
        cutoff = next[2499].score;
      }
    }
    beam=next.sort((a,b)=>a.score-b.score).slice(0,2500);
    if(!beam.length)return null;
  }
  for(const state of beam) {
    const slots=pools.map((p,i)=>({...p,options:groups[i][state.chosen[i]].meals}));
    if(menuCombinationsFeasible(slots,targets)&&hasExactMenus(slots,pools,count))return slots;
  }
  const repairStates=beam.slice(0,3),seen=new Set<string>();
  for(const state of beam){const key=[state.chosen[0],state.chosen[state.chosen.length-1],...pools.flatMap((p,i)=>p.slot==='post_workout'?[state.chosen[i]]:[])].join(':');if(!seen.has(key)){seen.add(key);repairStates.push(state);}if(repairStates.length>=30)break;}
  if(repair)for(const state of new Set(repairStates)){
    checkDeadline?.();
    const fixed=repair(pools.map((p,i)=>({...p,options:groups[i][state.chosen[i]].meals})));
    if(fixed&&hasExactMenus(fixed,pools,count)&&menuCombinationsFeasible(fixed,targets))return fixed;
  }
  return null;
}

/** Prefer familiar recovery and higher-fiber snacks after finding a feasible set. */
function preferPracticalOptions(slots: MenuDay['slots'], pools: MenuDay['slots'], targets: MacroTargets, shared: ReadonlySet<MealSlot>) {
  const fruitGrams = (meal: Meal) => meal.components.reduce((grams, component) =>
    grams + (component.foodItem.swapGroup === 'fresh_fruit' ? component.grams : 0), 0);
  const eggsAndPotato = (meal: Meal) => meal.components.some(c => c.foodItem.id === 'egg_whole') &&
    meal.components.some(c => c.foodItem.id === 'boiled_potato');
  const result = slots.map(slot => ({...slot, options: [...slot.options]}));
  for (const [index, slot] of result.entries()) {
    if (shared.has(slot.slot)) continue;
    const recovery = slot.slot === 'post_workout';
    if (recovery ? slot.options.some(eggsAndPotato) : !['morning_snack', 'afternoon_snack', 'night_snack'].includes(slot.slot)) continue;
    const candidates = pools[index].options.filter(meal => !recovery || eggsAndPotato(meal))
      .map(meal => ({meal, grams: fruitGrams(meal), identity: menuIdentity(meal)}))
      .sort((a, b) => b.grams - a.grams || b.meal.totalFiber - a.meal.totalFiber);
    for (const [optionIndex, original] of slot.options.entries()) {
      const grams = fruitGrams(original);
      const replacement = candidates.find(({meal, grams: candidateGrams, identity}) => {
        if (!recovery && (candidateGrams <= grams || meal.totalFiber <= original.totalFiber)) return false;
        if (slot.options.some((other, i) => i !== optionIndex &&
          (menuIdentity(other) === identity || other.templateId === meal.templateId))) return false;
        slot.options[optionIndex] = meal;
        const feasible = menuCombinationsFeasible(result, targets);
        slot.options[optionIndex] = original;
        return feasible;
      });
      if (!replacement) continue;
      slot.options[optionIndex] = replacement.meal;
      if (recovery) break;
    }
  }
  return result;
}

/** Prefer a shared menu wherever an existing complete menu group can serve
 * both days. Each retained day still validates all independent choices. */
function shareDayMenus(rest: MenuDay, workout: MenuDay, eligible: MealPlanEngine['canUseProfessionalMeal']) {
  const restSlots = [...rest.slots];
  const workoutSlots = [...workout.slots];
  const commonSlots = restSlots.flatMap((slot, restIndex) => {
    const workoutIndex = workoutSlots.findIndex(item => item.slot === slot.slot);
    if (workoutIndex < 0) return [];
    const trainingSlot = workoutSlots[workoutIndex];
    return [{ restIndex, workoutIndex, slot, trainingSlot,
      restCanShare: slot.options.every(meal => eligible(meal, true)),
      workoutCanShare: trainingSlot.options.every(meal => eligible(meal, false)) }];
  });
  let sharedBest = 0;
  const visit = (index: number, shared: number) => {
    if (shared + commonSlots.length - index <= sharedBest) return;
    if (index === commonSlots.length) {
      if (menuCombinationsFeasible(restSlots, rest.targets) && menuCombinationsFeasible(workoutSlots, workout.targets)) {
        sharedBest = shared;
        rest.slots = [...restSlots];
        workout.slots = [...workoutSlots];
      }
      return;
    }
    const { restIndex, workoutIndex, slot, trainingSlot, restCanShare, workoutCanShare } = commonSlots[index];
    if (restCanShare) {
      workoutSlots[workoutIndex] = slot;
      visit(index + 1, shared + 1);
      workoutSlots[workoutIndex] = trainingSlot;
    }
    if (workoutCanShare) {
      restSlots[restIndex] = trainingSlot;
      visit(index + 1, shared + 1);
      restSlots[restIndex] = slot;
    }
    visit(index + 1, shared);
  };
  visit(0, 0);
}

export function generatePrintedPlan(
  a: RealIntake,
  revision: number,
  count: number,
  policy: ProteinEnginePolicy,
  date: string,
  notes = "",
  engine: Pick<MealPlanEngine, 'generateDailyMealPlan' | 'getProfessionalMealOptions'> & Partial<Pick<MealPlanEngine, 'rebalanceProfessionalMenus' | 'canUseProfessionalMeal'>> = { generateDailyMealPlan, getProfessionalMealOptions, rebalanceProfessionalMenus, canUseProfessionalMeal },
  context: Pick<MealExperienceContext, 'mealStructure' | 'proteinPrices'> = {},
  checkDeadline?: () => void,
): PrintedPlan {
  if (!Number.isInteger(count) || count < 1 || count > 5)
    throw new Error("تعداد منو باید بین ۱ تا ۵ باشد.");
  if (!a.display_name.trim() || a.display_name.trim().length > 80 || !revision)
    throw new Error("نام و اطلاعات پرونده را ابتدا ذخیره کنید.");
  const referenceDate = new Date(date + "T12:00:00");
  if (!proNutritionDraftAllowed(a, referenceDate))
    throw new Error(
      "برای این شرایط از تدوین اختصاصی متخصص استفاده کنید.",
    );
  const preferences = {
    vegetarianStatus: a.vegetarian_status,
    allergies: a.allergies,
  };
  const days: MenuDay[] = [];
  const dayPools: MenuDay['slots'][] = [];
  for (const workout of a.workout_days > 0 ? [false, true] : [false]) {
    checkDeadline?.();
    const { targets, trace } = calculateFullNutritionPlanWithTrace({
      weightKg: a.weight_kg,
      heightCm: a.height_cm,
      birthDateISO: a.birth_date,
      gender: a.gender,
      activityLevel: a.activity_level,
      goal: a.goal,
      trainingType: a.training_type === "none" ? null : a.training_type,
      proteinBudgetPreference: a.protein_budget,
      proteinPolicy: policy,
      isWorkoutDay: workout,
      referenceDate,
    });
    const base = engine.generateDailyMealPlan(
      targets,
      a.weight_kg,
      preferences,
      workout,
      date,
      { ...context, proteinBudgetPreference: a.protein_budget },
    );
    if (base.remainingTargetsUnmet)
      throw new MealPlanFeasibilityError(
        { kcal: targets.targetCalories, protein: targets.proteinGrams, carbs: targets.carbGrams, fat: targets.fatGrams },
        base.meals.reduce((total, meal) => ({
          kcal: total.kcal + meal.totalKcal, protein: total.protein + meal.totalProtein,
          carbs: total.carbs + meal.totalCarbs, fat: total.fat + meal.totalFat,
        }), { kcal: 0, protein: 0, carbs: 0, fat: 0 }),
      );
    const referenceCalories = base.meals.reduce((total, meal) => total + meal.totalKcal, 0);
    const eligible = (meal: Meal) =>
      (engine.canUseProfessionalMeal?.(meal, workout) ?? true) &&
      professionalRecipeAllowed(meal.components.map(c => c.foodItem));
    const pools = base.meals.map(meal => {
      checkDeadline?.();
      return {
        slot: meal.slot, label: meal.label,
        options: (count === 1 && eligible(meal)
          ? [meal] : [meal, ...engine.getProfessionalMealOptions(meal, preferences, workout, targets, referenceCalories)])
          .filter(eligible),
      };
    });
    let slots = count === 1 && pools.every(pool => pool.options.length === 1) ? pools
      : selectProfessionalMenus(pools,targets,count,engine.rebalanceProfessionalMenus?slots=>engine.rebalanceProfessionalMenus!(slots,targets,base.meals,pools,checkDeadline):undefined,checkDeadline);
    if(!slots || !hasExactMenus(slots,pools,count) || slots.some(slot => slot.options.some(meal => !eligible(meal))) || !menuCombinationsFeasible(slots,targets)) {
      checkDeadline?.();
      const exact = exhaustiveMenuSearch(pools, targets, count);
      if (exact.kind !== 'found') {
        throw new ProMenuCountError(count,pools.map(slot=>({slot:slot.slot,label:slot.label,available:new Set(slot.options.map(menuIdentity)).size})),exact.kind);
      }
      slots = exact.slots;
    }
    if(!menuCombinationsFeasible(slots,targets))throw new Error('مجموع منوها با اهداف موتور سازگار نیست.');
    days.push({ workout, targets, trace, slots });
    dayPools.push(pools);
  }
  if (days.length === 2 && engine.canUseProfessionalMeal) shareDayMenus(days[0], days[1], engine.canUseProfessionalMeal);
  const shared = new Set(days.length === 2 ? days[0].slots.filter(slot => days[1].slots.includes(slot)).map(slot => slot.slot) : []);
  for (const [index, day] of days.entries()) {
    day.slots = preferPracticalOptions(day.slots, dayPools[index], day.targets, shared);
  }
  return {
    version: 1,
    menu_contract:'exact-v2',
    created_at: new Date().toISOString(),
    date,
    display_name: a.display_name.trim(),
    intake_revision: revision,
    requested_menus: count,
    notes: notes.trim().slice(0, 2000),
    days,
  };
}
export { mealDescription, roundFa } from './mealDisplay.ts';
