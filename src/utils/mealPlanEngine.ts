import {professionalMenusFeasible,professionalMenuViolation,professionalMenuBounds,menuTargetVector,menuNutrients,type ProfessionalMenuSlot} from './professionalMenuEnvelope.ts';
import { describeProfessionalRecipe, professionalMenuIdentity, professionalMenuVarietyPenalty, professionalRecipeAllowed } from './professionalMenuPolicy.ts';
import { foodAllowedByAllergens } from './allergens.ts';
/**
 * mealPlanEngine.ts
 * ─────────────────────────────────────────────────────────────────────────
 * DYNAMIC, deterministic meal-plan generation. No AI, no invented numbers.
 *
 * Architecture (bottom to top):
 *   1. Supabase food_items          - atomic foods + serving guardrails
 *   2. Supabase food_substitutes    - approved swap graph
 *   3. Supabase meal_templates      - culturally coherent meal structures
 *   4. SLOT_DISTRIBUTION     - reverse-engineered from a real, verified
 *                              professional diet plan (see below)
 *   5. generateDailyMealPlan - fills each template dynamically per user
 *
 * Every user gets the SAME templates but DIFFERENT gram amounts, because
 * amounts are computed live from that user's own MacroTargets. Two users
 * with different weight/goal/gender will see different portion sizes for
 * the exact same meal structure - that's the point.
 * ─────────────────────────────────────────────────────────────────────────
 */

import type {
  DailyMealPlan,
  DietaryPreferencesJson,
  FoodItem,
  FoodSwapOption,
  MacroTargets,
  Meal,
  MealComponent,
  MealSlot,
  MealTemplate,
  NutritionCatalog,
  PortionRule,
} from '@/types';
import {
  evaluateFoodQualityFromComponents,
  foodQualityPenalty,
} from './nutritionQuality.ts';
import { historyOfMeals, MEAL_POLICY_VERSION, MEAL_SHARES, mealExperiencePenalty, pricedProteinCost, type MealExperienceContext, type MealHistoryItem } from './mealExperience.ts';
// ============================================================================
// RUNTIME NUTRITION CATALOG
// ============================================================================
// Production data is loaded from Supabase before meal generation. Keeping the
// engine dependent on an injected catalog prevents a hidden second source of
// truth in the app bundle while preserving deterministic, pure calculations.
type EngineCatalog = {
  catalog: NutritionCatalog;
  foodsById: ReadonlyMap<string, FoodItem>;
  templatesById: ReadonlyMap<string, MealTemplate>;
  neighbors: ReadonlyMap<string, readonly string[]>;
};

export class NutritionCatalogNotLoadedError extends Error {
  constructor() {
    super('دیتابیس غذایی به‌تن هنوز بارگذاری نشده است.');
    this.name = 'NutritionCatalogNotLoadedError';
  }
}

const foodById = (engine: EngineCatalog, id: string): FoodItem => {
  const f = engine.foodsById.get(id);
  if (!f) throw new Error(`[mealPlanEngine] Unknown food item id: ${id}`);
  return f;
};

/**
 * Returns the stable substitution universe for one food.
 *
 * The database stores approved directed edges, but the UI concept is an
 * equivalence set: if A can replace B, the user must be able to navigate back
 * from B to A, and repeated swaps must not make options disappear. We therefore
 * treat active edges as undirected at runtime, include the full connected
 * component, and also include same-role foods in the same explicit swap group.
 * Meal-context, allergy and macro-equivalence gates are applied later.
 */
function getSubstitutesForWithCatalog(engine: EngineCatalog, foodItemId: string): FoodItem[] {
  const catalog = engine.catalog;
  const source = foodById(engine, foodItemId);
  const visited = new Set<string>([foodItemId]);
  const queue = [foodItemId];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    for (const neighbor of engine.neighbors.get(currentId) ?? []) {
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);
      queue.push(neighbor);
    }
  }

  // Same-group foods are an intentional fallback for catalog gaps. This is
  // especially useful for vegetables, dairy and plant proteins where explicit
  // pairwise edges can be incomplete. The role check prevents unsafe category
  // jumps even if metadata is misconfigured.
  for (const food of catalog.foods) {
    if (
      food.id !== foodItemId &&
      food.role === source.role &&
      food.swapGroup === source.swapGroup
    ) {
      visited.add(food.id);
    }
  }

  visited.delete(foodItemId);
  return [...visited].map(id => foodById(engine, id));
}

// ============================================================================
// 4 - SLOT DISTRIBUTION
// ============================================================================

const MEAL_SLOT_LABELS: Record<MealSlot, string> = {
  breakfast: 'صبحانه',
  morning_snack: 'میان‌وعده صبح',
  lunch: 'ناهار',
  afternoon_snack: 'میان‌وعده عصر',
  dinner: 'شام',
  night_snack: 'قبل از خواب',
  post_workout: 'پس از تمرین',
};

const SLOT_ORDER: readonly MealSlot[] = [
  'breakfast', 'morning_snack', 'lunch', 'afternoon_snack', 'dinner', 'night_snack',
];

// ============================================================================
// 5 - DIETARY FILTERING — fail closed
// ============================================================================

function isFoodAllowed(food: FoodItem, preferences: DietaryPreferencesJson): boolean {
  return (
    foodAllowedByAllergens(food, preferences.allergies) &&
    !food.excludedForVegetarian.includes(preferences.vegetarianStatus)
  );
}

const isSnack = (slot: MealSlot) => slot === 'morning_snack' || slot === 'afternoon_snack' || slot === 'night_snack';

// Menu curation rules apply both to catalog recipes and generated substitutions.
function curatedCombinationAllowed(slot: MealSlot, ids: readonly string[]): boolean {
  if (ids.includes('mixed_nuts')) return false;
  if (ids.includes('oats_dry') && ['low_fat_cheese', 'low_fat_yogurt', 'egg_whole', 'egg_white'].some(id => ids.includes(id))) return false;
  if (isSnack(slot) && ids.includes('low_fat_cheese') && ids.includes('apple')) return false;
  return slot !== 'breakfast' || !['whole_grain_toast', 'low_fat_milk', 'walnut', 'fresh_cucumber_tomato'].every(id => ids.includes(id));
}

function isTemplateEligible(
  engine: EngineCatalog, template: MealTemplate,
  preferences: DietaryPreferencesJson,
  isWorkoutDay: boolean
): boolean {
  if (template.isWorkoutDayOnly && !isWorkoutDay) return false;
  if (template.isRestDayOnly && isWorkoutDay) return false;
  if (
    template.restrictedDietOnly &&
    preferences.vegetarianStatus === 'none' &&
    preferences.allergies.length === 0
  ) return false;
  if (
    template.vegetarianStatusesOnly?.length &&
    !template.vegetarianStatusesOnly.includes(preferences.vegetarianStatus)
  ) return false;
  return curatedCombinationAllowed(template.slot, template.slots.map(fill => fill.primaryFoodItemId)) &&
    template.slots.every((slotFill) => isFoodAllowed(foodById(engine, slotFill.primaryFoodItemId), preferences));
}

export class MealPlanGenerationError extends Error {
  slot: MealSlot;
  readonly reason: 'no-eligible-options' | 'search-limit' | 'weekly-limit';

  constructor(slot: MealSlot, message: string, reason: MealPlanGenerationError['reason'] = 'search-limit') {
    super(message);
    this.name = 'MealPlanGenerationError';
    this.slot = slot;
    this.reason = reason;
  }
}

export class MealPlanFeasibilityError extends Error {
  target: MacroVector;
  actual: MacroVector;

  constructor(target: MacroVector, actual: MacroVector) {
    super(
      'موتور در محدودهٔ جست‌وجو برنامه‌ای با حجم واقعی و نزدیک به اهداف تغذیه‌ای پیدا نکرد.'
    );
    this.name = 'MealPlanFeasibilityError';
    this.target = target;
    this.actual = actual;
  }
}

// ============================================================================
// 6 - PORTION OPTIMIZER
// ============================================================================

type MacroVector = { kcal: number; protein: number; carbs: number; fat: number };

type ResolvedTemplate = {
  components: MealComponent[];
  totals: MacroVector;
  score: number;
  kcalDeviation: number;
};

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function componentFromUnits(food: FoodItem, units: number): MealComponent {
  return {
    foodItem: food,
    units: round2(units),
    grams: Math.round(units * food.gramsPerUnit),
    kcal: Math.round(units * food.kcalPerUnit),
    protein: round1(units * food.proteinPerUnit),
    carbs: round1(units * food.carbsPerUnit),
    fat: round1(units * food.fatPerUnit),
    fiber: round1(units * food.fiberPerUnit),
  };
}

function addTotals(a: MacroVector, b: MealComponent): MacroVector {
  return {
    kcal: a.kcal + b.kcal,
    protein: a.protein + b.protein,
    carbs: a.carbs + b.carbs,
    fat: a.fat + b.fat,
  };
}

function range(min: number, max: number, step: number): number[] {
  const out: number[] = [];
  for (let value = min; value <= max + 1e-9; value += step) {
    out.push(round2(value));
  }
  return out;
}

export function isPracticalMeal(slot: MealSlot, components: MealComponent[], complete = true): boolean {
  if (complete && !curatedCombinationAllowed(slot, components.map(c => c.foodItem.id))) return false;
  if (slot === 'breakfast') {
    // Product serving guardrails for bread-based breakfasts. Evaluate the
    // share only after all ingredients are present in the solver's beam.
    const bread = components.filter(c => c.foodItem.swapGroup === 'bread');
    if (bread.reduce((sum, c) => sum + c.grams, 0) > 120) return false;
    const kcal = components.reduce((sum, c) => sum + c.kcal, 0);
    if (complete && components.length > 1 && bread.reduce((sum, c) => sum + c.kcal, 0) > kcal * .70) return false;
    for (const id of ['egg_whole','egg_white']) {
      if (components.filter(c=>c.foodItem.id===id).reduce((n,c)=>n+c.units,0)>3.001) return false;
    }
  }
  if (slot === 'post_workout') {
    if (components.reduce((n,c)=>n+c.grams,0)>350) return false;
    if (components.some(c=>c.foodItem.qualityTags.includes('protein_supplement') && c.units>1)) return false;
  }
  return true;
}

function fitsMealProtein(slot: MealSlot, protein: number, target: number): boolean {
  return !['breakfast', 'lunch', 'dinner'].includes(slot) || protein >= target * .5;
}

function fixedPortion(template: MealTemplate, index: number, foodId: string): number | undefined {
  const ingredient = template.slots[index];
  return ingredient && !ingredient.dynamicUnits && ingredient.primaryFoodItemId === foodId
    ? ingredient.fixedUnits ?? 1
    : undefined;
}

function portionRuleFor(engine: EngineCatalog, food: FoodItem): PortionRule {
  const rule = engine.catalog.portionRules[food.id];
  if (!rule) {
    throw new Error(`[mealPlanEngine] Missing portion rule for food: ${food.id}`);
  }
  return rule;
}

function desiredUnitsForTarget(engine: EngineCatalog, food: FoodItem, target: MacroVector): number {
  if (food.role === 'starch' && food.carbsPerUnit > 0) return target.carbs / food.carbsPerUnit;
  if (food.role === 'fat' && food.fatPerUnit > 0) return target.fat / food.fatPerUnit;
  if (food.role === 'protein' && food.proteinPerUnit > 0) return target.protein / food.proteinPerUnit;
  if (food.role === 'dairy' && food.proteinPerUnit > 0) return target.protein / food.proteinPerUnit;
  if (food.role === 'fruit' && food.carbsPerUnit > 0) return target.carbs / food.carbsPerUnit;
  return portionRuleFor(engine, food).typicalUnits;
}

function portionCandidates(engine: EngineCatalog, food: FoodItem, target?: MacroVector, slot?: MealSlot): number[] {
  const base = portionRuleFor(engine, food);
  const cap = slot === 'breakfast' && ['egg_white','egg_whole'].includes(food.id) ? 3 : base.hardMaxUnits;
  const rule = {...base, hardMaxUnits: Math.min(base.hardMaxUnits,cap), softMaxUnits: Math.min(base.softMaxUnits,cap)};
  if (!target) return range(rule.minUnits, rule.softMaxUnits, rule.step);

  const desiredUnits = desiredUnitsForTarget(engine, food, target);
  // Search slightly past the desired amount when necessary, but never relax
  // the hard ceiling. High-energy users are handled by distributing food
  // across the day, not by turning one serving into an extreme portion.
  const adaptiveMax = Math.min(
    rule.hardMaxUnits,
    Math.max(rule.softMaxUnits, desiredUnits * 1.15)
  );
  const snappedMax = Math.max(
    rule.minUnits,
    Math.floor((adaptiveMax + 1e-9) / rule.step) * rule.step
  );
  return range(rule.minUnits, snappedMax, rule.step);
}

function portionRealismPenalty(engine: EngineCatalog, food: FoodItem, units: number): number {
  const rule = portionRuleFor(engine, food);
  if (units > rule.hardMaxUnits + 1e-9) return Number.POSITIVE_INFINITY;

  const typicalDistance = Math.abs(units - rule.typicalUnits) / Math.max(rule.typicalUnits, rule.step);
  const overSoft = Math.max(0, units - rule.softMaxUnits) / Math.max(rule.hardMaxUnits - rule.softMaxUnits, rule.step);

  // Staying near a typical serving is a small preference; crossing Soft Max
  // is a much stronger signal. Hard Max is enforced separately and absolutely.
  return 0.015 * typicalDistance * typicalDistance + 0.35 * overSoft * overSoft;
}

function mealMassLimitGrams(slot: MealSlot, slotKcalTarget: number): number {
  const base: Record<MealSlot, number> = {
    breakfast: 650,
    morning_snack: 425,
    lunch: 900,
    afternoon_snack: 500,
    dinner: 800,
    night_snack: 350,
    post_workout: 350,
  };

  // For unusually high-energy plans allow some extra total meal volume, while
  // individual-food hard limits remain unchanged. The upper bound keeps a
  // single meal from drifting toward kilogram-plus portions.
  const extra = Math.max(0, slotKcalTarget - 800) * 0.35;
  return Math.min(base[slot] + extra, slot === 'lunch' ? 1050 : slot === 'dinner' ? 950 : base[slot] + 150);
}

function mealMassGrams(components: MealComponent[]): number {
  return components.reduce((sum, component) => sum + component.grams, 0);
}

function mealRealismPenalty(engine: EngineCatalog, components: MealComponent[]): number {
  return components.reduce(
    (sum, component) => sum + portionRealismPenalty(engine, component.foodItem, component.units),
    0
  );
}

function normalizedDeviation(actual: number, target: number): number {
  return Math.abs(actual - target) / Math.max(1, target);
}

/**
 * Energy gets the strongest weight. Macro targets guide composition, but an
 * individual meal is never allowed to chase protein/carbs by blowing through
 * its calorie budget. A sharp overshoot penalty begins above +5%.
 */
function scoreTotals(actual: MacroVector, target: MacroVector): number {
  const kcalDev = normalizedDeviation(actual.kcal, target.kcal);
  const proteinDev = normalizedDeviation(actual.protein, target.protein);
  const carbDev = normalizedDeviation(actual.carbs, target.carbs);
  const fatDev = normalizedDeviation(actual.fat, target.fat);

  const kcalOverRatio = Math.max(0, actual.kcal / Math.max(1, target.kcal) - 1);
  const severeOver = Math.max(0, kcalOverRatio - 0.05);
  const proteinUnder = Math.max(0, target.protein - actual.protein) / Math.max(1, target.protein);

  return (
    7 * kcalDev +
    3.5 * proteinDev +
    1.1 * carbDev +
    1.1 * fatDev +
    20 * kcalOverRatio * kcalOverRatio +
    60 * severeOver * severeOver +
    0.75 * proteinUnder
  );
}

function resolveTemplate(
  engine: EngineCatalog, template: MealTemplate, slotTargets: MacroVector,
  hardMealMass = mealMassLimitGrams(template.slot, slotTargets.kcal),
): ResolvedTemplate {
  const foods = template.slots.map((slotFill) => foodById(engine, slotFill.primaryFoodItemId));
  const candidateSets = foods.map((food, index) => {
    const fixed = fixedPortion(template, index, food.id);
    if (fixed === undefined) return portionCandidates(engine, food, slotTargets, template.slot);
    const rule = portionRuleFor(engine, food);
    if (!Number.isFinite(fixed) || fixed <= 0 || fixed > rule.hardMaxUnits) return [];
    return [fixed];
  });
  if (candidateSets.some(candidates => !candidates.length)) {
    throw new Error(`[mealPlanEngine] Could not resolve template ${template.id}`);
  }
  const servings = candidateSets.map((units, index) => units.map(amount => ({
    component: componentFromUnits(foods[index], amount),
    penalty: portionRealismPenalty(engine, foods[index], amount),
  })));

  type Bounds = { min: MacroVector; max: MacroVector };
  const remainingBounds: Bounds[] = Array.from({ length: foods.length + 1 }, () => ({
    min: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
    max: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
  }));

  // For each suffix, compute the independent min/max contribution still
  // available. This lets the beam keep states that can still reach the target
  // instead of greedily preferring whichever food appears first.
  for (let i = foods.length - 1; i >= 0; i--) {
    const components = servings[i].map(serving => serving.component);
    const minComp: MacroVector = {
      kcal: Math.min(...components.map((c) => c.kcal)),
      protein: Math.min(...components.map((c) => c.protein)),
      carbs: Math.min(...components.map((c) => c.carbs)),
      fat: Math.min(...components.map((c) => c.fat)),
    };
    const maxComp: MacroVector = {
      kcal: Math.max(...components.map((c) => c.kcal)),
      protein: Math.max(...components.map((c) => c.protein)),
      carbs: Math.max(...components.map((c) => c.carbs)),
      fat: Math.max(...components.map((c) => c.fat)),
    };
    remainingBounds[i] = {
      min: {
        kcal: minComp.kcal + remainingBounds[i + 1].min.kcal,
        protein: minComp.protein + remainingBounds[i + 1].min.protein,
        carbs: minComp.carbs + remainingBounds[i + 1].min.carbs,
        fat: minComp.fat + remainingBounds[i + 1].min.fat,
      },
      max: {
        kcal: maxComp.kcal + remainingBounds[i + 1].max.kcal,
        protein: maxComp.protein + remainingBounds[i + 1].max.protein,
        carbs: maxComp.carbs + remainingBounds[i + 1].max.carbs,
        fat: maxComp.fat + remainingBounds[i + 1].max.fat,
      },
    };
  }

  const boundDeviation = (current: number, minRemaining: number, maxRemaining: number, target: number) => {
    const minPossible = current + minRemaining;
    const maxPossible = current + maxRemaining;
    if (target < minPossible) return (minPossible - target) / Math.max(1, target);
    if (target > maxPossible) return (target - maxPossible) / Math.max(1, target);
    return 0;
  };

  const lowerBoundScore = (totals: MacroVector, remaining: Bounds): number => {
    const kcalDev = boundDeviation(totals.kcal, remaining.min.kcal, remaining.max.kcal, slotTargets.kcal);
    const proteinDev = boundDeviation(totals.protein, remaining.min.protein, remaining.max.protein, slotTargets.protein);
    const carbDev = boundDeviation(totals.carbs, remaining.min.carbs, remaining.max.carbs, slotTargets.carbs);
    const fatDev = boundDeviation(totals.fat, remaining.min.fat, remaining.max.fat, slotTargets.fat);
    const alreadyOver = Math.max(0, totals.kcal / Math.max(1, slotTargets.kcal) - 1.05);
    return 7 * kcalDev + 3.5 * proteinDev + 1.1 * carbDev + 1.1 * fatDev + 50 * alreadyOver * alreadyOver;
  };

  type BeamState = {
    components: MealComponent[];
    totals: MacroVector;
    grams: number;
    realismPenalty: number;
    rank: number;
  };
  const BEAM_WIDTH = 120;
  let beam: BeamState[] = [{
    components: [],
    totals: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
    grams: 0,
    realismPenalty: 0,
    rank: 0,
  }];

  for (let index = 0; index < foods.length; index++) {
    const expanded: BeamState[] = [];
    const remaining = remainingBounds[index + 1];
    const complete = index === foods.length - 1;

    for (const state of beam) {
      for (const { component, penalty } of servings[index]) {
        const totals = addTotals(state.totals, component);
        const grams = state.grams + component.grams;

        // Remaining components only add calories and mass; branches already far
        // above either hard boundary cannot recover.
        if (totals.kcal > slotTargets.kcal * 1.35 && !complete) continue;
        if (grams > hardMealMass) continue;
        if (complete && !fitsMealProtein(template.slot, totals.protein, slotTargets.protein)) continue;

        const components = [...state.components, component];
        if (!isPracticalMeal(template.slot, components, complete)) continue;
        const realismPenalty = state.realismPenalty + penalty;
        expanded.push({
          components,
          totals,
          grams,
          realismPenalty,
          rank: lowerBoundScore(totals, remaining) + realismPenalty,
        });
      }
    }

    expanded.sort((a, b) => a.rank - b.rank);
    beam = expanded.slice(0, BEAM_WIDTH);
  }

  if (beam.length === 0) {
    throw new Error(`[mealPlanEngine] Could not resolve template ${template.id}`);
  }

  beam.sort((a, b) => {
    const aOver = a.totals.kcal > slotTargets.kcal * 1.05 ? 1 : 0;
    const bOver = b.totals.kcal > slotTargets.kcal * 1.05 ? 1 : 0;
    if (aOver !== bOver) return aOver - bOver;
    return (scoreTotals(a.totals, slotTargets) + a.realismPenalty) -
      (scoreTotals(b.totals, slotTargets) + b.realismPenalty);
  });

  const best = beam[0];
  const bestScore = scoreTotals(best.totals, slotTargets) + best.realismPenalty;

  return {
    components: best.components,
    totals: {
      kcal: Math.round(best.totals.kcal),
      protein: round1(best.totals.protein),
      carbs: round1(best.totals.carbs),
      fat: round1(best.totals.fat),
    },
    score: bestScore,
    kcalDeviation: normalizedDeviation(best.totals.kcal, slotTargets.kcal),
  };
}

// ============================================================================
// 7 - DETERMINISTIC VARIETY
// ============================================================================

function dateSeed(dateStr: string): number {
  let h = 0;
  for (let i = 0; i < dateStr.length; i++) {
    h = (h * 31 + dateStr.charCodeAt(i)) >>> 0;
  }
  return h;
}

type ResolvedOption = {
  slot: MealSlot;
  template: MealTemplate;
  resolved: ResolvedTemplate;
  locked?: Meal;
};

function getResolvedOptions(
  engine: EngineCatalog, slot: MealSlot,
  candidates: MealTemplate[],
  slotTargets: MacroVector
): ResolvedOption[] {
  const ranked = candidates
    .flatMap((template) => {
      try {
        const resolved=resolveTemplate(engine, template,slotTargets);
        return resolved.totals.kcal<=slotTargets.kcal*1.35 ? [{slot,template,resolved}] : [];
      } catch (error) {
        if(error instanceof Error && error.message.includes('Could not resolve template')) return [];
        throw error;
      }
    })
    .sort((a, b) => a.resolved.score - b.resolved.score);

  if (ranked.length === 0) {
    throw new MealPlanGenerationError(slot,'ترکیب مجاز با اندازهٔ مناسب برای این وعده پیدا نشد.');
  }

  // Keep every eligible template in the day-level frontier. Some options are
  // intentionally a poor fit for the slot in isolation (for example a lean
  // protein night snack), but can be exactly what the whole day needs after
  // global portion refinement. With the current catalog this is at most five
  // options per slot, so the search remains bounded.
  return ranked;
}

function buildMeal(option: ResolvedOption): Meal {
  const { slot, template, resolved } = option;
  return {
    slot,
    label: MEAL_SLOT_LABELS[slot],
    templateId: template.id,
    templateName: template.displayName,
    components: resolved.components,
    totalKcal: resolved.totals.kcal,
    totalProtein: resolved.totals.protein,
    totalCarbs: resolved.totals.carbs,
    totalFat: resolved.totals.fat,
    totalFiber: round1(resolved.components.reduce((sum, component) => sum + component.fiber, 0)),
    consumed: false,
  };
}

function scoreDailyTotals(actual: MacroVector, target: MacroVector): number {
  const kcalDev = normalizedDeviation(actual.kcal, target.kcal);
  const proteinDev = normalizedDeviation(actual.protein, target.protein);
  const carbDev = normalizedDeviation(actual.carbs, target.carbs);
  const fatDev = normalizedDeviation(actual.fat, target.fat);
  const kcalOverRatio = Math.max(0, actual.kcal / Math.max(1, target.kcal) - 1);
  const severeOver = Math.max(0, kcalOverRatio - 0.03);
  const proteinUnder = Math.max(0, target.protein - actual.protein) / Math.max(1, target.protein);

  // Keep the optimizer away from calorie-underfilled local optima; the
  // unchanged feasibility gate below remains the final authority.
  return (
    8.5 * kcalDev +
    40 * Math.max(0, 0.95 - actual.kcal / Math.max(1, target.kcal)) +
    6 * proteinDev +
    4 * carbDev +
    3 * fatDev +
    24 * kcalOverRatio * kcalOverRatio +
    80 * severeOver * severeOver +
    1.5 * proteinUnder
  );
}

function chooseDailyCombination(
  optionsBySlot: ResolvedOption[][],
  targets: MacroTargets,
  seed: number
): ResolvedOption[] {
  const dailyTarget: MacroVector = {
    kcal: targets.targetCalories,
    protein: targets.proteinGrams,
    carbs: targets.carbGrams,
    fat: targets.fatGrams,
  };

  type Bounds = { min: MacroVector; max: MacroVector };
  const suffixBounds: Bounds[] = Array.from({ length: optionsBySlot.length + 1 }, () => ({
    min: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
    max: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
  }));

  for (let index = optionsBySlot.length - 1; index >= 0; index--) {
    const options = optionsBySlot[index];
    const min: MacroVector = {
      kcal: Math.min(...options.map((o) => o.resolved.totals.kcal)),
      protein: Math.min(...options.map((o) => o.resolved.totals.protein)),
      carbs: Math.min(...options.map((o) => o.resolved.totals.carbs)),
      fat: Math.min(...options.map((o) => o.resolved.totals.fat)),
    };
    const max: MacroVector = {
      kcal: Math.max(...options.map((o) => o.resolved.totals.kcal)),
      protein: Math.max(...options.map((o) => o.resolved.totals.protein)),
      carbs: Math.max(...options.map((o) => o.resolved.totals.carbs)),
      fat: Math.max(...options.map((o) => o.resolved.totals.fat)),
    };
    suffixBounds[index] = {
      min: addVector(min, suffixBounds[index + 1].min),
      max: addVector(max, suffixBounds[index + 1].max),
    };
  }

  const boundDeviation = (current: number, remaining: { min: number; max: number }, target: number) => {
    const minPossible = current + remaining.min;
    const maxPossible = current + remaining.max;
    if (target < minPossible) return (minPossible - target) / Math.max(1, target);
    if (target > maxPossible) return (target - maxPossible) / Math.max(1, target);
    return 0;
  };

  const lowerBoundDailyScore = (totals: MacroVector, remaining: Bounds) => {
    const kcalDev = boundDeviation(totals.kcal, { min: remaining.min.kcal, max: remaining.max.kcal }, dailyTarget.kcal);
    const proteinDev = boundDeviation(totals.protein, { min: remaining.min.protein, max: remaining.max.protein }, dailyTarget.protein);
    const carbDev = boundDeviation(totals.carbs, { min: remaining.min.carbs, max: remaining.max.carbs }, dailyTarget.carbs);
    const fatDev = boundDeviation(totals.fat, { min: remaining.min.fat, max: remaining.max.fat }, dailyTarget.fat);
    const alreadyOver = Math.max(0, totals.kcal / Math.max(1, dailyTarget.kcal) - 1.03);
    return 8.5 * kcalDev + 6 * proteinDev + 4 * carbDev + 3 * fatDev + 80 * alreadyOver * alreadyOver;
  };

  type CandidateDay = {
    options: ResolvedOption[];
    totals: MacroVector;
    localScoreSum: number;
  };

  const DAY_BEAM_WIDTH = 400;
  let beam: CandidateDay[] = [{
    options: [],
    totals: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
    localScoreSum: 0,
  }];

  for (let slotIndex = 0; slotIndex < optionsBySlot.length; slotIndex++) {
    const expanded: CandidateDay[] = [];
    for (const state of beam) {
      for (const option of optionsBySlot[slotIndex]) {
        expanded.push({
          options: [...state.options, option],
          totals: addVector(state.totals, option.resolved.totals),
          localScoreSum: state.localScoreSum + option.resolved.score,
        });
      }
    }

    const remaining = suffixBounds[slotIndex + 1];
    expanded.sort((a, b) =>
      (lowerBoundDailyScore(a.totals, remaining) + 0.02 * a.localScoreSum) -
      (lowerBoundDailyScore(b.totals, remaining) + 0.02 * b.localScoreSum)
    );
    beam = expanded.slice(0, DAY_BEAM_WIDTH);
  }

  const completed = beam
    .map((candidate) => ({
      ...candidate,
      score: scoreDailyTotals(candidate.totals, dailyTarget) + 0.02 * candidate.localScoreSum,
    }))
    .sort((a, b) => a.score - b.score);

  const best = completed[0];
  if (!best) throw new Error('[mealPlanEngine] Could not build a daily combination.');

  const tied = completed.filter((candidate) =>
    Math.abs(candidate.score - best.score) < 0.005 &&
    candidate.totals.kcal <= dailyTarget.kcal * 1.03
  );

  return (tied.length > 0 ? tied[seed % tied.length] : best).options;
}

function subtractComponent(total: MacroVector, component: MealComponent): MacroVector {
  return {
    kcal: total.kcal - component.kcal,
    protein: total.protein - component.protein,
    carbs: total.carbs - component.carbs,
    fat: total.fat - component.fat,
  };
}

function addVector(a: MacroVector, b: MacroVector): MacroVector {
  return {
    kcal: a.kcal + b.kcal,
    protein: a.protein + b.protein,
    carbs: a.carbs + b.carbs,
    fat: a.fat + b.fat,
  };
}

/**
 * Second-stage day-wide portion refinement.
 *
 * The template resolver optimizes each meal against its own slot budget. That is
 * necessary for meal quality, but small per-slot rounding/food-composition errors
 * can stack in the same direction over six meals. This pass keeps the selected
 * foods/templates fixed and only nudges legal portion sizes to improve the whole
 * day's calorie + macro fit.
 */
function refineDailyPortions(
  engine: EngineCatalog, chosen: ResolvedOption[],
  targets: MacroTargets,
  feasibilityFirst = false,
  preservePortions = false,
  allocationTargets = targets,
  regularSlots: readonly MealSlot[] = chosen.map(option => option.slot).filter(slot => slot !== 'post_workout'),
): ResolvedOption[] {
  const dailyTarget: MacroVector = {
    kcal: targets.targetCalories,
    protein: targets.proteinGrams,
    carbs: targets.carbGrams,
    fat: targets.fatGrams,
  };

  const refined = chosen.map((option) => ({
    ...option,
    resolved: {
      ...option.resolved,
      components: option.resolved.components.map((component) => ({ ...component })),
      totals: { ...option.resolved.totals },
    },
  }));

  let dailyTotals = refined.reduce<MacroVector>(
    (acc, option) => addVector(acc, option.resolved.totals),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 }
  );

  const combinedScore = (
    candidateDaily: MacroVector,
    candidateMeal: MacroVector,
    slotTarget: MacroVector,
    components: MealComponent[],
    slot: MealSlot
  ) => {
    if (!isPracticalMeal(slot, components) || !fitsMealProtein(slot, candidateMeal.protein, slotTarget.protein)) return Number.POSITIVE_INFINITY;
    const kcalRatio = candidateMeal.kcal / Math.max(1, slotTarget.kcal);
    if (kcalRatio < 0.55 || kcalRatio > 1.35) return Number.POSITIVE_INFINITY;
    if (mealMassGrams(components) > mealMassLimitGrams(slot, slotTarget.kcal)) {
      return Number.POSITIVE_INFINITY;
    }
    return (
      scoreDailyTotals(candidateDaily, dailyTarget) +
      (feasibilityFirst ? 1000 * feasibilityViolation(candidateDaily, dailyTarget) : 0) +
      0.035 * scoreTotals(candidateMeal, slotTarget) +
      0.05 * mealRealismPenalty(engine, components)
    );
  };

  // Coordinate descent is deterministic and cheap here: ~20 components × a
  // small candidate list × four passes. Stop early when a full pass is stable.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;

    for (const [optionIndex, option] of refined.entries()) {
      if (option.locked) continue;
      const slotTarget = getSlotTargets(option.slot, allocationTargets, regularSlots);

      for (let index = 0; index < option.resolved.components.length; index++) {
        const current = option.resolved.components[index];
        if (fixedPortion(option.template, index, current.foodItem.id) !== undefined) continue;
        const original = chosen[optionIndex].resolved.components[index];
        const step = portionRuleFor(engine, current.foodItem).step;
        const withoutCurrentMeal = subtractComponent(option.resolved.totals, current);
        const withoutCurrentDay = subtractComponent(dailyTotals, current);

        let bestComponent = current;
        let bestMeal = option.resolved.totals;
        let bestDay = dailyTotals;
        let bestScore = combinedScore(
          dailyTotals,
          option.resolved.totals,
          slotTarget,
          option.resolved.components,
          option.slot
        );

        if (preservePortions) bestScore += .04 * Math.abs(current.units - original.units) / step;
        const rule = portionRuleFor(engine, current.foodItem);
        const candidates = feasibilityFirst
          ? range(rule.minUnits, rule.hardMaxUnits, rule.step)
          : portionCandidates(engine, current.foodItem, slotTarget, option.slot);
        for (const units of candidates) {
          if (preservePortions && Math.abs(units - original.units) > Math.max(step, original.units * .25) + 1e-9) continue;
          const candidateComponent = componentFromUnits(current.foodItem, units);
          const candidateMeal = addTotals(withoutCurrentMeal, candidateComponent);
          const candidateDay = addTotals(withoutCurrentDay, candidateComponent);
          const candidateComponents = option.resolved.components.map((component, candidateIndex) =>
            candidateIndex === index ? candidateComponent : component
          );
          const candidateScore = (preservePortions ? .04 * Math.abs(units - original.units) / step : 0) + combinedScore(
            candidateDay,
            candidateMeal,
            slotTarget,
            candidateComponents,
            option.slot
          );

          if (candidateScore + 1e-9 < bestScore) {
            bestScore = candidateScore;
            bestComponent = candidateComponent;
            bestMeal = candidateMeal;
            bestDay = candidateDay;
          }
        }

        if (bestComponent.units !== current.units) {
          option.resolved.components[index] = bestComponent;
          option.resolved.totals = bestMeal;
          dailyTotals = bestDay;
          changed = true;
        }
      }
    }

    if (!changed) break;
  }

  for (const option of refined) {
    if (option.locked) continue;
    option.resolved.totals = {
      kcal: Math.round(option.resolved.totals.kcal),
      protein: round1(option.resolved.totals.protein),
      carbs: round1(option.resolved.totals.carbs),
      fat: round1(option.resolved.totals.fat),
    };
  }

  return refined;
}

function totalResolvedOptions(options: ResolvedOption[]): MacroVector {
  return options.reduce<MacroVector>(
    (acc, option) => addVector(acc, option.resolved.totals),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 }
  );
}

function scoreResolvedDay(engine: EngineCatalog, options: ResolvedOption[], dailyTarget: MacroVector): number {
  const nutritionScore = scoreDailyTotals(totalResolvedOptions(options), dailyTarget);
  const realismScore = options.reduce(
    // Recorded meals are facts, including custom foods outside the catalog.
    (sum, option) => sum + (option.locked ? 0 : mealRealismPenalty(engine, option.resolved.components)),
    0
  );
  return nutritionScore + 0.05 * realismScore;
}

/**
 * Coordinate descent can perfect portions inside a chosen template set, but it
 * cannot replace a structurally carb-heavy snack with a protein/fat-heavier one.
 * This deterministic local search tries one template replacement per slot and
 * re-runs portion refinement, keeping a replacement only when the whole day's
 * macro score improves.
 */
function refineDailyTemplates(
  engine: EngineCatalog, initial: ResolvedOption[],
  optionsBySlot: ResolvedOption[][],
  targets: MacroTargets,
  feasibilityFirst = false
): ResolvedOption[] {
  const dailyTarget: MacroVector = {
    kcal: targets.targetCalories,
    protein: targets.proteinGrams,
    carbs: targets.carbGrams,
    fat: targets.fatGrams,
  };
  const objective = (day: ResolvedOption[]) => scoreResolvedDay(engine, day, dailyTarget) +
    (feasibilityFirst ? 1000 * feasibilityViolation(totalResolvedOptions(day), dailyTarget) : 0);
  let best = refineDailyPortions(engine, initial, targets, feasibilityFirst);
  let bestScore = objective(best);

  for (let pass = 0; pass < 2; pass++) {
    let changed = false;

    for (let slotIndex = 0; slotIndex < optionsBySlot.length; slotIndex++) {
      let slotBest = best;
      let slotBestScore = bestScore;

      for (const replacement of optionsBySlot[slotIndex]) {
        if (replacement.template.id === best[slotIndex].template.id) continue;
        const candidateBase = best.map((option, index) =>
          index === slotIndex ? replacement : option
        );
        const candidate = refineDailyPortions(engine, candidateBase, targets, feasibilityFirst);
        const candidateScore = objective(candidate);

        if (candidateScore + 1e-9 < slotBestScore) {
          slotBest = candidate;
          slotBestScore = candidateScore;
        }
      }

      if (slotBest !== best) {
        best = slotBest;
        bestScore = slotBestScore;
        changed = true;
      }
    }

    if (!changed) break;
  }

  return best;
}


function resolvedComponents(options: ResolvedOption[]): MealComponent[] {
  return options.flatMap((option) => option.resolved.components);
}

function qualityPenaltyForResolvedDay(options: ResolvedOption[], targets: MacroTargets): number {
  return foodQualityPenalty(
    evaluateFoodQualityFromComponents(resolvedComponents(options), targets.targetCalories)
  );
}

function dailyDeviationSummary(options: ResolvedOption[], targets: MacroTargets) {
  const actual = totalResolvedOptions(options);
  return {
    actual,
    kcalSigned: (actual.kcal - targets.targetCalories) / Math.max(1, targets.targetCalories),
    protein: normalizedDeviation(actual.protein, targets.proteinGrams),
    carbs: normalizedDeviation(actual.carbs, targets.carbGrams),
    fat: normalizedDeviation(actual.fat, targets.fatGrams),
  };
}

// Distance outside the existing feasibility envelope. This changes search
// priority only; the final acceptance thresholds and portion caps stay intact.
function feasibilityViolation(actual: MacroVector, target: MacroVector): number {
  const protein = normalizedDeviation(actual.protein, target.protein);
  const carbs = normalizedDeviation(actual.carbs, target.carbs);
  const fat = normalizedDeviation(actual.fat, target.fat);
  const kcal = (actual.kcal - target.kcal) / Math.max(1, target.kcal);
  const minimum = protein <= 0.03 && carbs <= 0.03 && fat <= 0.03 ? -0.06 : -0.05;
  return Math.max(0, kcal - 0.03) + Math.max(0, minimum - kcal) +
    Math.max(0, protein - 0.10) + Math.max(0, carbs - 0.10) + Math.max(0, fat - 0.10);
}

function isDailyPlanFeasible(options: ResolvedOption[], targets: MacroTargets): boolean {
  const deviation = dailyDeviationSummary(options, targets);
  const macrosVeryClose =
    deviation.protein <= 0.03 &&
    deviation.carbs <= 0.03 &&
    deviation.fat <= 0.03;
  const minimumCalorieDeviation = macrosVeryClose ? -0.06 : -0.05;

  return (
    deviation.kcalSigned <= 0.03 &&
    deviation.kcalSigned >= minimumCalorieDeviation &&
    deviation.protein <= 0.10 &&
    deviation.carbs <= 0.10 &&
    deviation.fat <= 0.10
  );
}

/**
 * Secondary food-quality repair pass.
 *
 * Nutrition v2 remains authoritative. We only accept a higher-fiber / higher-
 * quality template choice when the existing calorie/macro feasibility gates
 * still pass and the nutrition score does not materially deteriorate.
 */
function repairDailyQuality(
  engine: EngineCatalog, initial: ResolvedOption[],
  optionsBySlot: ResolvedOption[][],
  targets: MacroTargets
): ResolvedOption[] {
  const dailyTarget: MacroVector = {
    kcal: targets.targetCalories,
    protein: targets.proteinGrams,
    carbs: targets.carbGrams,
    fat: targets.fatGrams,
  };

  let best = initial;
  let bestQualityPenalty = qualityPenaltyForResolvedDay(best, targets);
  let bestNutritionScore = scoreDailyTotals(totalResolvedOptions(best), dailyTarget);

  for (let pass = 0; pass < 2; pass++) {
    let changed = false;

    for (let slotIndex = 0; slotIndex < optionsBySlot.length; slotIndex++) {
      let slotBest = best;
      let slotBestQuality = bestQualityPenalty;
      let slotBestNutrition = bestNutritionScore;

      for (const replacement of optionsBySlot[slotIndex]) {
        if (replacement.template.id === best[slotIndex].template.id) continue;

        const candidateBase = best.map((option, index) =>
          index === slotIndex ? replacement : option
        );
        const candidate = refineDailyPortions(engine, candidateBase, targets);
        if (!isDailyPlanFeasible(candidate, targets)) continue;

        const candidateQuality = qualityPenaltyForResolvedDay(candidate, targets);
        if (candidateQuality >= slotBestQuality - 0.015) continue;

        const candidateNutrition = scoreDailyTotals(totalResolvedOptions(candidate), dailyTarget);
        // Quality is secondary: do not trade a meaningfully better macro fit
        // for a cosmetic quality gain. Small rounding-level changes are fine.
        const allowedNutritionScore = Math.max(slotBestNutrition + 0.08, slotBestNutrition * 1.20);
        if (candidateNutrition > allowedNutritionScore) continue;

        slotBest = candidate;
        slotBestQuality = candidateQuality;
        slotBestNutrition = candidateNutrition;
      }

      if (slotBest !== best) {
        best = slotBest;
        bestQualityPenalty = slotBestQuality;
        bestNutritionScore = slotBestNutrition;
        changed = true;
      }
    }

    if (!changed) break;
  }

  return best;
}

function assertDailyPlanFeasible(options: ResolvedOption[], targets: MacroTargets): void {
  if (isDailyPlanFeasible(options, targets)) return;
  const actual = totalResolvedOptions(options);
  const target: MacroVector = {
    kcal: targets.targetCalories,
    protein: targets.proteinGrams,
    carbs: targets.carbGrams,
    fat: targets.fatGrams,
  };
  throw new MealPlanFeasibilityError(target, actual);
}

// Changing one serving at a time can get stuck at the meal's mass limit.
// Re-solve the same recipe against the day-wide gap with its original limits.
function repairConstrainedPortions(
  engine: EngineCatalog, chosen: ResolvedOption[], targets: MacroTargets, slots: readonly MealSlot[],
): ResolvedOption[] {
  const total = totalResolvedOptions(chosen);
  for (const [index, option] of chosen.entries()) {
    const slot = getSlotTargets(option.slot, targets, slots);
    const minKcal = slot.kcal * .55;
    const maxKcal = slot.kcal * 1.35;
    const own = option.resolved.totals;
    const adjusted = {
      kcal: Math.min(maxKcal, Math.max(minKcal, own.kcal + targets.targetCalories - total.kcal)),
      protein: Math.max(slot.protein * .5, own.protein + targets.proteinGrams - total.protein),
      carbs: Math.max(0, own.carbs + targets.carbGrams - total.carbs),
      fat: Math.max(0, own.fat + targets.fatGrams - total.fat),
    };
    try {
      const resolved = resolveTemplate(engine, option.template, adjusted, mealMassLimitGrams(option.slot, slot.kcal));
      const { kcal, protein } = resolved.totals;
      if (kcal < minKcal || kcal > maxKcal || !fitsMealProtein(option.slot, protein, slot.protein)) continue;
      const candidate = [...chosen];
      candidate[index] = { ...option, resolved };
      if (isDailyPlanFeasible(candidate, targets)) return candidate;
    } catch (error) {
      if (!(error instanceof Error && error.message.includes('Could not resolve template'))) throw error;
    }
  }
  return chosen;
}

function repairMealExperience(
  engine: EngineCatalog, initial: ResolvedOption[], optionsBySlot: ResolvedOption[][],
  targets: MacroTargets, context: MealExperienceContext, date: string, seed: number
): ResolvedOption[] {
  const asMeals = (options: ResolvedOption[]) => options.map(o => ({slot: o.slot, components: o.resolved.components}));
  let best = initial;
  let bestPenalty = mealExperiencePenalty(asMeals(best), context);
  const qualityLimit = qualityPenaltyForResolvedDay(initial, targets) + 0.15;
  const initialDeviation = dailyDeviationSummary(initial, targets);
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (let index = 0; index < best.length; index++) {
      // Date affects preference order, but never the eligibility/feasibility gates.
      const choices = [...optionsBySlot[index]].sort((a,b) =>
        dateSeed(`${seed}:${a.template.id}`) - dateSeed(`${seed}:${b.template.id}`));
      let slotBest = best;
      let slotPenalty = bestPenalty;
      for (const choice of choices) {
        if (choice.template.id === best[index].template.id) continue;
        const candidateBase = best.map((o,i) => i === index ? choice : o);
        const candidate = refineDailyPortions(engine, candidateBase, targets);
        if (!isDailyPlanFeasible(candidate, targets)) continue;
        const deviation = dailyDeviationSummary(candidate, targets);
        if (deviation.protein > Math.max(.04, initialDeviation.protein + .02) ||
            deviation.carbs > initialDeviation.carbs + .03 ||
            deviation.fat > initialDeviation.fat + .03) continue;
        if (qualityPenaltyForResolvedDay(candidate, targets) > qualityLimit) continue;
        const penalty = mealExperiencePenalty(asMeals(candidate), context);
        const comparesCost = context.proteinBudgetPreference === 'economic' && context.proteinPrices &&
          Math.abs(penalty - slotPenalty) < 1e-9;
        const cost = comparesCost ? pricedProteinCost(asMeals(candidate), date, context.proteinPrices) : undefined;
        const currentCost = cost === undefined ? undefined : pricedProteinCost(asMeals(slotBest), date, context.proteinPrices);
        if (penalty < slotPenalty - 0.01 || (cost !== undefined && currentCost !== undefined && cost < currentCost)) {
          slotBest = candidate;
          slotPenalty = penalty;
        }
      }
      if (slotBest !== best) { best = slotBest; bestPenalty = slotPenalty; changed = true; }
    }
    if (!changed) break;
  }
  return best;
}

// ============================================================================
// 8 - MAIN ENTRY POINT
// ============================================================================

function generateDailyMealPlanWithCatalog(
  engine: EngineCatalog, targets: MacroTargets,
  _weightKg: number,
  preferences: DietaryPreferencesJson,
  isWorkoutDay: boolean,
  date: string = new Date().toISOString().slice(0, 10),
  context: MealExperienceContext = {},
): DailyMealPlan {
  const structure = context.mealStructure;
  const regularSlots: readonly MealSlot[] = structure?.regularSlots ?? SLOT_ORDER;
  if (structure && (typeof structure.includePostWorkout !== 'boolean' || new Set(regularSlots).size !== regularSlots.length ||
    regularSlots.some(slot => !SLOT_ORDER.includes(slot)) || !(['breakfast', 'lunch', 'dinner'] as const).every(slot => regularSlots.includes(slot)))) {
    throw new TypeError('چیدمان وعده‌ها باید صبحانه، ناهار و شام و میان‌وعده‌های بدون تکرار داشته باشد.');
  }
  const excludedLock = context.lockedMeals?.find(meal => meal.slot !== 'post_workout' && !regularSlots.includes(meal.slot));
  if (excludedLock) throw new MealPlanGenerationError(excludedLock.slot, 'چیدمان انتخاب‌شده باید وعدهٔ ثبت‌شده را حفظ کند.');
  const belowWeeklyLimit = (template: MealTemplate) => context.templateUsesThisWeek === undefined ||
    template.maxPerWeek === undefined || (context.templateUsesThisWeek.get(template.id) ?? 0) < template.maxPerWeek;
  const postLocked = context.lockedMeals?.find(m=>m.slot==='post_workout');
  if ((isWorkoutDay && (structure?.includePostWorkout ?? true)) || postLocked) {
    const prefs = context.proteinBudgetPreference ?? 'performance';
    const wholeFoodRecovery = prefs === 'economic' ? ['pw_eggs_potato','pw_chicken_potato'] : ['pw_chicken_potato','pw_eggs_potato'];
    const preferred = [...(prefs === 'performance' ? ['pw_whey_water'] : []), ...wholeFoodRecovery, 'pw_plant_bowl','pw_pea_water'];
    const eligible = preferred.map(id=>engine.templatesById.get(id)).filter(t=>t && t.slot === 'post_workout' && isTemplateEligible(engine, t,preferences,true));
    const template = eligible.find(t => t && belowWeeklyLimit(t));
    if (!postLocked && !template) {
      if (eligible.length) throw new MealPlanGenerationError('post_workout', 'سقف تکرار هفتگی گزینه‌های پس از تمرین پر شده است.', 'weekly-limit');
      throw new MealPlanGenerationError('post_workout','گزینهٔ مجاز پس از تمرین در کاتالوگ موجود نیست.', 'no-eligible-options');
    }
    const components = template?.slots.map(s=>componentFromUnits(foodById(engine, s.primaryFoodItemId),s.fixedUnits ?? 1)) ?? [];
    const totals = components.reduce(addTotals,{kcal:0,protein:0,carbs:0,fat:0});
    const post = postLocked ?? buildMeal({slot:'post_workout',template:template!,resolved:{components,totals,score:0,kcalDeviation:0}});
    const remaining = {...targets,targetCalories:targets.targetCalories-post.totalKcal,proteinGrams:targets.proteinGrams-post.totalProtein,carbGrams:targets.carbGrams-post.totalCarbs,fatGrams:targets.fatGrams-post.totalFat};
    remaining.proteinCal = remaining.proteinGrams * 4;
    remaining.carbCal = remaining.carbGrams * 4;
    remaining.fatCal = remaining.fatGrams * 9;
    if (Object.values(remaining).some(v=>typeof v==='number'&&v<0)) throw new MealPlanGenerationError('post_workout','هدف روزانه برای این ترکیب کافی نیست.');
    const rest = generateRegularMealPlan(engine, remaining, preferences, Boolean(structure && isWorkoutDay), date,
      {...context,lockedMeals:context.lockedMeals?.filter(m=>m.slot!=='post_workout')}, regularSlots, belowWeeklyLimit);
    const dinnerIndex = rest.meals.findIndex(meal => meal.slot === 'dinner');
    const meals = [...rest.meals.slice(0,dinnerIndex),post,...rest.meals.slice(dinnerIndex)];
    return {...rest,targets,isWorkoutDay:true,meals};
  }
  return generateRegularMealPlan(engine, targets, preferences, isWorkoutDay, date, context, regularSlots, belowWeeklyLimit);
}

function generateRegularMealPlan(
  engine: EngineCatalog, targets: MacroTargets, preferences: DietaryPreferencesJson, isWorkoutDay: boolean, date: string,
  context: MealExperienceContext, regularSlots: readonly MealSlot[], belowWeeklyLimit: (template: MealTemplate) => boolean,
): DailyMealPlan {
  const seed = dateSeed(date);

  const optionsBySlot: ResolvedOption[][] = regularSlots.map((slot) => {
    const locked = context.lockedMeals?.find(m => m.slot === slot);
    if (locked) return [{slot, locked,
      template: {id:locked.templateId,slot,displayName:locked.templateName,slots:[],isWorkoutDayOnly:false,isRestDayOnly:false,goalTags:[]},
      resolved: {components:locked.components,totals:{kcal:locked.totalKcal,protein:locked.totalProtein,carbs:locked.totalCarbs,fat:locked.totalFat},score:0,kcalDeviation:0}
    }];
    const slotTargets = getSlotTargets(slot, targets, regularSlots);

    const eligible = engine.catalog.mealTemplates.filter(
      (template) => template.slot === slot && isTemplateEligible(engine, template, preferences, isWorkoutDay)
    );

    if (eligible.length === 0) {
      throw new MealPlanGenerationError(
        slot,
        `هیچ ترکیب غذایی امنی برای ${MEAL_SLOT_LABELS[slot]} با محدودیت‌های انتخاب‌شده پیدا نشد.`,
        'no-eligible-options'
      );
    }
    const withinLimit = eligible.filter(belowWeeklyLimit);
    if (!withinLimit.length) throw new MealPlanGenerationError(slot, 'سقف تکرار هفتگی گزینه‌های مجاز این وعده پر شده است.', 'weekly-limit');
    return getResolvedOptions(engine, slot, withinLimit, slotTargets);
  });

  const chosen = chooseDailyCombination(optionsBySlot, targets, seed);
  let macroRefined = refineDailyTemplates(engine, chosen, optionsBySlot, targets);
  if (!isDailyPlanFeasible(macroRefined, targets) && !context.lockedMeals?.length) {
    // Normal optimization can settle just outside an acceptance boundary because
    // realism/local meal scores outweigh a tiny daily shortfall. Retry once,
    // with bounded search that prioritizes satisfying the unchanged constraints.
    macroRefined = refineDailyTemplates(engine, macroRefined, optionsBySlot, targets, true);
    if (!isDailyPlanFeasible(macroRefined, targets)) {
      macroRefined = repairConstrainedPortions(engine, macroRefined, targets, regularSlots);
    }
  }
  const qualityRefined = repairDailyQuality(engine, macroRefined, optionsBySlot, targets);
  const refined = repairMealExperience(engine, qualityRefined, optionsBySlot, targets, context, date, seed);
  const remainingTargetsUnmet = !isDailyPlanFeasible(refined, targets);
  if (!context.lockedMeals?.length) assertDailyPlanFeasible(refined, targets);
  const meals = refined.map(option => option.locked ? {...option.locked, consumed:true} : buildMeal(option));

  return { date, isWorkoutDay, targets, meals, remainingTargetsUnmet };
}

// ============================================================================
// 9 - SWAPS
// ============================================================================

function getSwapCandidatesForComponentWithCatalog(
  engine: EngineCatalog, component: MealComponent,
  preferences: DietaryPreferencesJson
): FoodItem[] {
  return getSubstitutesForWithCatalog(engine, component.foodItem.id).filter((food) => isFoodAllowed(food, preferences));
}

function allRealisticPortionCandidates(engine: EngineCatalog, food: FoodItem): number[] {
  const rule = portionRuleFor(engine, food);
  return range(rule.minUnits, rule.hardMaxUnits, rule.step);
}

function signedDeviation(actual: number, target: number): number {
  return (actual - target) / Math.max(1, target);
}

function swapEquivalenceScore(original: MealComponent, candidate: MealComponent): number {
  const role = original.foodItem.role;
  const kcalDev = Math.abs(signedDeviation(candidate.kcal, original.kcal));
  const proteinDev = Math.abs(candidate.protein - original.protein) / Math.max(5, original.protein);
  const carbDev = Math.abs(candidate.carbs - original.carbs) / Math.max(10, original.carbs);
  const fatDev = Math.abs(candidate.fat - original.fat) / Math.max(5, original.fat);

  if (role === 'protein') return 6 * proteinDev + 2.5 * kcalDev + 1.2 * fatDev + 0.4 * carbDev;
  if (role === 'starch') return 6 * carbDev + 2.5 * kcalDev + 0.6 * proteinDev + 0.5 * fatDev;
  if (role === 'fat') return 6 * fatDev + 2.5 * kcalDev + 0.5 * proteinDev + 0.5 * carbDev;
  if (role === 'dairy') return 3.5 * proteinDev + 2.5 * kcalDev + 1.5 * carbDev + 1.2 * fatDev;
  if (role === 'fruit') return 5 * carbDev + 2.5 * kcalDev + 0.5 * proteinDev;
  return 3 * carbDev + 2.5 * kcalDev + proteinDev + fatDev;
}

function isMacroEquivalentSwap(original: MealComponent, candidate: MealComponent): boolean {
  const role = original.foodItem.role;
  const kcalDev = Math.abs(signedDeviation(candidate.kcal, original.kcal));
  const proteinDev = Math.abs(candidate.protein - original.protein) / Math.max(5, original.protein);
  const carbDev = Math.abs(candidate.carbs - original.carbs) / Math.max(10, original.carbs);
  const fatDev = Math.abs(candidate.fat - original.fat) / Math.max(5, original.fat);
  const fatDeltaGrams = candidate.fat - original.fat;
  const sameSwapGroup = original.foodItem.swapGroup === candidate.foodItem.swapGroup;

  // The role-defining macro is the hard invariant. Calories are a second
  // invariant. For protein swaps, a large fat INCREASE is blocked, while a
  // leaner whole-food replacement is allowed when protein and calories remain
  // within tolerance (for example ground beef -> chicken breast).
  if (role === 'protein') {
    return proteinDev <= 0.12 && kcalDev <= 0.35 && fatDeltaGrams <= 8;
  }
  if (role === 'starch') {
    // Bread-to-bread swaps are allowed a slightly wider carb tolerance because
    // countable slices are discrete. Example: 50 g Sangak -> 2 whole-grain
    // toast slices keeps calories close but cannot land on an exact carb gram.
    return sameSwapGroup
      ? carbDev <= 0.20 && kcalDev <= 0.15
      : carbDev <= 0.12 && kcalDev <= 0.25;
  }
  if (role === 'fat') {
    return fatDev <= 0.15 && kcalDev <= 0.25;
  }
  if (role === 'dairy') {
    return proteinDev <= 0.20 && kcalDev <= 0.35 && carbDev <= 0.30 && fatDeltaGrams <= 5;
  }
  if (role === 'fruit') {
    return carbDev <= 0.15 && kcalDev <= 0.25;
  }
  return carbDev <= 0.35 && kcalDev <= 0.40;
}

function swapFailureReason(original: MealComponent, candidate: MealComponent): string {
  const role = original.foodItem.role;
  if (role === 'protein') {
    const proteinDev = Math.abs(candidate.protein - original.protein) / Math.max(5, original.protein);
    const kcalDev = Math.abs(signedDeviation(candidate.kcal, original.kcal));
    const fatDelta = candidate.fat - original.fat;
    if (proteinDev > 0.12) return 'با مقدار واقع‌بینانه، پروتئین معادل این ماده تأمین نمی‌شود.';
    if (fatDelta > 8) return 'برای پروتئین مشابه، چربی این جایگزین بیش از حد افزایش می‌یابد.';
    if (kcalDev > 0.35) return 'برای مقدار معادل، اختلاف کالری این جایگزین بیش از حد است.';
  }
  return 'این ماده در محدودهٔ مصرف واقع‌بینانه، معادل ماکرویی مستقیم مناسبی نیست.';
}

function mealWithReplacement(meal: Meal, componentIndex: number, replacement: MealComponent): Meal {
  const components = meal.components.map((component, index) =>
    index === componentIndex ? replacement : component
  );
  const totals = components.reduce<MacroVector>(
    (acc, component) => addTotals(acc, component),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 }
  );
  return {
    ...meal,
    components,
    totalKcal: Math.round(totals.kcal),
    totalProtein: round1(totals.protein),
    totalCarbs: round1(totals.carbs),
    totalFat: round1(totals.fat),
    totalFiber: round1(components.reduce((sum, component) => sum + component.fiber, 0)),
  };
}

function isSwapAllowedForMeal(engine: EngineCatalog, food: FoodItem, slot: MealSlot): boolean {
  if (food.swapAllowedMeals.includes(slot)) return true;

  // Defensive metadata fallback: if a food is already used by a normal active
  // template in this exact slot, it is contextually valid even if an older DB
  // row forgot to list the slot in swap_allowed_meals. Restricted-diet-only
  // templates do not widen the normal swap UI.
  return engine.catalog.mealTemplates.some((template) =>
    template.slot === slot &&
    !template.restrictedDietOnly &&
    template.slots.some((templateSlot) => templateSlot.primaryFoodItemId === food.id)
  );
}

function swapContextPenalty(original: FoodItem, replacement: FoodItem): number {
  const groupPenalty = original.swapGroup === replacement.swapGroup ? 0 : 0.75;
  // Priority is deliberately a small tie-breaker. Macro safety always dominates.
  return groupPenalty + replacement.swapPriority * 0.001;
}

function buildSwapOption(
  engine: EngineCatalog, meal: Meal,
  componentIndex: number,
  replacement: FoodItem,
  referenceComponent: MealComponent = meal.components[componentIndex]
): FoodSwapOption {
  const original = referenceComponent;
  let bestComponent = componentFromUnits(replacement, portionRuleFor(engine, replacement).minUnits);
  let bestScore = Number.POSITIVE_INFINITY;

  for (const units of allRealisticPortionCandidates(engine, replacement)) {
    const candidate = componentFromUnits(replacement, units);
    if (!isPracticalMeal(meal.slot, mealWithReplacement(meal, componentIndex, candidate).components)) continue;
    const score =
      swapEquivalenceScore(original, candidate) +
      0.05 * portionRealismPenalty(engine, replacement, units) +
      swapContextPenalty(original.foodItem, replacement);
    if (score < bestScore) {
      bestScore = score;
      bestComponent = candidate;
    }
  }

  const updatedMeal = mealWithReplacement(meal, componentIndex, bestComponent);
  const practical = isPracticalMeal(meal.slot, updatedMeal.components);
  const isEquivalent = practical && isMacroEquivalentSwap(original, bestComponent);
  return {
    foodItem: replacement,
    replacementComponent: bestComponent,
    updatedMeal,
    isEquivalent,
    reason: !practical ? 'این مقدار با اندازهٔ مناسب این وعده سازگار نیست.' : isEquivalent ? undefined : swapFailureReason(original, bestComponent),
    score: bestScore,
    kcalDeviationPct: signedDeviation(bestComponent.kcal, original.kcal) * 100,
    proteinDeviationPct: signedDeviation(bestComponent.protein, original.protein) * 100,
    carbDeviationPct: signedDeviation(bestComponent.carbs, original.carbs) * 100,
    fatDeviationPct: signedDeviation(bestComponent.fat, original.fat) * 100,
  };
}

function buildRestoreOption(
  meal: Meal,
  componentIndex: number,
  referenceComponent: MealComponent
): FoodSwapOption {
  return {
    foodItem: referenceComponent.foodItem,
    replacementComponent: referenceComponent,
    updatedMeal: mealWithReplacement(meal, componentIndex, referenceComponent),
    isEquivalent: true,
    isOriginal: true,
    score: -1,
    kcalDeviationPct: 0,
    proteinDeviationPct: 0,
    carbDeviationPct: 0,
    fatDeviationPct: 0,
  };
}

function eligibleSwapFoods(engine: EngineCatalog, reference: FoodItem, currentId: string, slot: MealSlot, preferences: DietaryPreferencesJson): FoodItem[] {
  return getSubstitutesForWithCatalog(engine, reference.id)
    .filter((food) => food.id !== currentId)
    .filter((food) => food.role === reference.role)
    .filter((food) => isFoodAllowed(food, preferences))
    .filter((food) => isSwapAllowedForMeal(engine, food, slot))
    .filter((food) => !(slot === 'breakfast' && reference.swapGroup === 'bread' && food.swapGroup !== 'bread'))
    .filter((food) => !(slot === 'afternoon_snack' && reference.swapGroup === 'fresh_fruit' && food.swapGroup !== 'fresh_fruit'));
}

/**
 * Returns pre-calculated swap options for one component. A swap is applied only
 * when the replacement is appropriate for the current meal context AND can
 * preserve the original component's defining macro/calories within explicit
 * tolerances. Other foods in the meal are intentionally NOT changed behind
 * the user's back.
 */
function getSwapOptionsForMealWithCatalog(
  engine: EngineCatalog, meal: Meal,
  componentIndex: number,
  preferences: DietaryPreferencesJson,
  referenceComponent?: MealComponent
): FoodSwapOption[] {
  if (componentIndex < 0 || componentIndex >= meal.components.length) return [];
  const current = meal.components[componentIndex];
  const reference = referenceComponent ?? current;

  // Candidate identity is anchored to the ORIGINAL generated component, not to
  // whatever food happens to be selected after one or more swaps. This keeps
  // the list stable and prevents macro drift across A -> B -> C transitions.
  const candidateFoods = eligibleSwapFoods(engine, reference.foodItem, current.foodItem.id, meal.slot, preferences);

  const options = candidateFoods.map((food) =>
    buildSwapOption(engine, meal, componentIndex, food, reference)
  );

  // After any swap, always expose an exact one-tap restore to the original
  // generated component. Re-solving its portion is intentionally avoided so
  // the user's plan can be restored byte-for-byte at this component.
  if (
    current.foodItem.id !== reference.foodItem.id &&
    isFoodAllowed(reference.foodItem, preferences) &&
    isSwapAllowedForMeal(engine, reference.foodItem, meal.slot)
  ) {
    options.push(buildRestoreOption(meal, componentIndex, reference));
  }

  return options
    .filter((option, index, all) =>
      all.findIndex((candidate) => candidate.foodItem.id === option.foodItem.id) === index
    )
    .sort((a, b) =>
      Number(Boolean(b.isOriginal)) - Number(Boolean(a.isOriginal)) ||
      Number(b.isEquivalent) - Number(a.isEquivalent) ||
      a.score - b.score
    );
}

export type MemberDayIntake = {
  skippedSlots: readonly string[];
  extraMeals: readonly Meal[];
};

function mealOption(engine: EngineCatalog, meal: Meal, locked: boolean): ResolvedOption {
  const template = engine.templatesById.get(meal.templateId.split('~')[0])
    ?? { id: meal.templateId, slot: meal.slot, displayName: meal.templateName, slots: [], isWorkoutDayOnly: false, isRestDayOnly: false, goalTags: [] };
  return {
    slot: meal.slot, template, locked: locked ? meal : undefined,
    resolved: {
      components: meal.components,
      totals: { kcal: meal.totalKcal, protein: meal.totalProtein, carbs: meal.totalCarbs, fat: meal.totalFat },
      score: 0, kcalDeviation: 0,
    },
  };
}

function memberAllocationTargets(plan: DailyMealPlan, replacement: Meal): MacroTargets {
  const post = replacement.slot === 'post_workout' ? replacement : plan.meals.find(m => m.slot === 'post_workout');
  if (!post) return plan.targets;
  return {
    ...plan.targets,
    targetCalories: plan.targets.targetCalories - post.totalKcal,
    proteinGrams: plan.targets.proteinGrams - post.totalProtein,
    carbGrams: plan.targets.carbGrams - post.totalCarbs,
    fatGrams: plan.targets.fatGrams - post.totalFat,
  };
}

/** Intake and every other meal are immutable during an edit. Rotation can
 * fit the new recipe's portions. An explicit component swap keeps its serving. */
function rebalanceMemberDayWithCatalog(
  engine: EngineCatalog, plan: DailyMealPlan, index: number, replacement: Meal, preferences: DietaryPreferencesJson, intake: MemberDayIntake,
  fitReplacement = false,
): DailyMealPlan | null {
  const current = plan.meals[index];
  if (!current || current.slot !== replacement.slot || current.consumed || intake.skippedSlots.includes(current.slot)) return null;

  const allocation = memberAllocationTargets(plan, replacement);
  const regularSlots = plan.meals.filter(meal => meal.slot !== 'post_workout').map(meal => meal.slot);
  if (replacement.slot !== 'post_workout') {
    const slotTarget = getSlotTargets(replacement.slot, allocation, regularSlots);
    if (replacement.totalKcal > slotTarget.kcal * 1.35 ||
      !fitsMealProtein(replacement.slot, replacement.totalProtein, slotTarget.protein) ||
      mealMassGrams(replacement.components) > mealMassLimitGrams(replacement.slot, slotTarget.kcal)) return null;
  }

  const meals = plan.meals.map((meal, i) => i === index ? replacement : meal);
  const included = meals.filter(m => m.consumed || !intake.skippedSlots.includes(m.slot));
  for (const meal of included) {
    if (meal.consumed) continue;
    if (!isPracticalMeal(meal.slot, meal.components) || !meal.components.every(component => {
      const food = engine.foodsById.get(component.foodItem.id);
      return food && isFoodAllowed(food, preferences) && Number.isFinite(component.units) &&
        component.units > 0 && component.units <= portionRuleFor(engine, food).hardMaxUnits;
    })) return null;
  }
  const options = [
    ...included.map(meal => mealOption(engine, meal, meal !== replacement || !fitReplacement || meal.slot === 'post_workout')),
    ...intake.extraMeals.map(meal => mealOption(engine, meal, true)),
  ];
  if (isDailyPlanFeasible(options, plan.targets)) return { ...plan, meals, remainingTargetsUnmet: false };
  if (!fitReplacement || replacement.slot === 'post_workout') return null;
  const refined = refineDailyPortions(engine, options, plan.targets, true, false, allocation, regularSlots);
  if (!isDailyPlanFeasible(refined, plan.targets)) return null;
  const { components, totalKcal, totalProtein, totalCarbs, totalFat, totalFiber } = buildMeal(refined[included.indexOf(replacement)]);
  meals[index] = { ...replacement, components, totalKcal, totalProtein, totalCarbs, totalFat, totalFiber };
  return { ...plan, meals, remainingTargetsUnmet: false };
}

export type MemberSwapOption = Pick<FoodSwapOption, 'foodItem' | 'replacementComponent'> & {
  plan: DailyMealPlan;
};

function getMemberSwapOptionsWithCatalog(
  engine: EngineCatalog, plan: DailyMealPlan, mealIndex: number, componentIndex: number, preferences: DietaryPreferencesJson,
  intake: MemberDayIntake, referenceComponent?: MealComponent,
): MemberSwapOption[] {
  const meal = plan.meals[mealIndex];
  const current = meal?.components[componentIndex];
  if (!current || meal.consumed || meal.slot === 'post_workout' || intake.skippedSlots.includes(meal.slot)) return [];
  const reference = referenceComponent ?? current;
  const liveReference = engine.foodsById.get(reference.foodItem.id);
  if (!liveReference) return [];
  const candidates = eligibleSwapFoods(engine, liveReference, current.foodItem.id, meal.slot, preferences);
  const restore = current.foodItem.id !== liveReference.id && isFoodAllowed(liveReference, preferences) &&
    isSwapAllowedForMeal(engine, liveReference, meal.slot);
  return [...(restore ? [liveReference] : []), ...candidates].flatMap(food => {
    const portions = food.id === liveReference.id
      ? [reference]
      : allRealisticPortionCandidates(engine, food).map(units => componentFromUnits(food, units))
        .sort((a, b) =>
          Number(isMacroEquivalentSwap(reference, b)) - Number(isMacroEquivalentSwap(reference, a)) ||
          swapEquivalenceScore(reference, a) - swapEquivalenceScore(reference, b) ||
          portionRealismPenalty(engine, food, a.units) - portionRealismPenalty(engine, food, b.units)
        );
    for (const replacementComponent of portions) {
      const replacement = mealWithReplacement(meal, componentIndex, replacementComponent);
      const updated = rebalanceMemberDayWithCatalog(engine, plan, mealIndex, replacement, preferences, intake);
      if (updated) return [{ foodItem: food, replacementComponent, plan: updated }];
    }
    return [];
  });
}

/** Backwards-compatible safe wrapper used by older call sites/tests. */
function swapComponentInMealWithCatalog(
  engine: EngineCatalog, meal: Meal,
  componentIndex: number,
  replacement: FoodItem,
  _slotTargets: MacroVector
): Meal {
  if (componentIndex < 0 || componentIndex >= meal.components.length) return meal;
  const option = buildSwapOption(engine, meal, componentIndex, replacement);
  return option.isEquivalent ? option.updatedMeal : meal;
}

export function getSlotTargets(slot: MealSlot, targets: MacroTargets, regularSlots: readonly MealSlot[] = SLOT_ORDER): MacroVector {
  const total = regularSlots.length === SLOT_ORDER.length ? 1 : regularSlots.reduce((sum, key) => sum + MEAL_SHARES[key], 0);
  const share = total > 0 && regularSlots.includes(slot) ? MEAL_SHARES[slot] / total : 0;
  return {
    kcal: targets.targetCalories * share,
    protein: targets.proteinGrams * share,
    carbs: targets.carbGrams * share,
    fat: targets.fatGrams * share,
  };
}

/** Specialist gram prescriptions use 5 g resolution; household/countable
 * portions retain the catalog step. Minimum/maximum servings never change. */
function professionalPortionCandidates(food:FoodItem,rule:PortionRule):number[] {
  const household=range(rule.minUnits,rule.hardMaxUnits,rule.step);
  if(food.unitLabel.trim()!=='گرم')return household;
  const grams=range(Math.ceil(rule.minUnits*food.gramsPerUnit/5)*5,Math.floor(rule.hardMaxUnits*food.gramsPerUnit/5)*5,5);
  return [...new Set([...household,...grams.map(g=>g/food.gramsPerUnit)])].sort((a,b)=>a-b);
}

function professionalCalorieCeiling(base:Meal,daily?:MacroTargets,referenceDayCalories?:number):number {
  if(base.slot==='post_workout')return Number.POSITIVE_INFINITY;
  // A daily solver may make one meal smaller than its intended share. That
  // incidental serving must not cap every alternative to the same tiny meal.
  return Math.max(Math.max(base.totalKcal,daily?getSlotTargets(base.slot,daily).kcal:0)*1.35,referenceDayCalories!==undefined&&daily?base.totalKcal+Math.max(0,daily.targetCalories*1.03-referenceDayCalories):0);
}

/** Pro alternatives are complete meals, so solve their legal portions against
 * the reference meal using the whole day's error scale, not a single slot's
 * protein-first score. Original fixed ingredients and serving caps stay fixed. */
function fitProfessionalMeal(engine:EngineCatalog, meal:Meal, reference:Meal, daily:MacroTargets, limits?:{min:number[];max:number[]},ceiling=professionalCalorieCeiling(reference,daily)):Meal {
  const template=engine.templatesById.get(meal.templateId.split('~')[0]);
  const target=menuNutrients.map((k,i)=>limits?(limits.min[i]<=limits.max[i]?Math.max(limits.min[i],Math.min(limits.max[i],reference[k])):(limits.min[i]+limits.max[i])/2):reference[k]);
  const scale=menuTargetVector(daily).map(value => Math.max(1, value));
  const massLimit=mealMassLimitGrams(meal.slot,Math.max(reference.totalKcal,getSlotTargets(meal.slot,daily).kcal));
  const candidates=meal.components.map((c,index)=>{
    if(template&&fixedPortion(template,index,c.foodItem.id)!==undefined)return[c];
    const rule=portionRuleFor(engine,c.foodItem);
    return (limits?professionalPortionCandidates(c.foodItem,rule):range(rule.minUnits,rule.hardMaxUnits,rule.step)).map(u=>componentFromUnits(c.foodItem,u));
  });
  const suffix=candidates.map((_,index)=>menuNutrients.map((__,k)=>{
    const nutrient=(['kcal','protein','carbs','fat'] as const)[k];
    return {min:candidates.slice(index+1).reduce((n,cs)=>n+Math.min(...cs.map(c=>c[nutrient])),0),max:candidates.slice(index+1).reduce((n,cs)=>n+Math.max(...cs.map(c=>c[nutrient])),0)};
  }));
  type State={components:MealComponent[];totals:number[];grams:number;cost:number};
  let beam:State[]=[{components:[],totals:[0,0,0,0],grams:0,cost:0}];
  const cost=(totals:number[],remaining:{min:number;max:number}[])=>{
    let sum=0;
    for(let k=0;k<totals.length;k++){
      const low=totals[k]+remaining[k].min,high=totals[k]+remaining[k].max;
      const distance=Math.max(0,low-target[k],target[k]-high)/scale[k];
      const outside=limits?Math.max(0,low-limits.max[k],limits.min[k]-high)/scale[k]:0;
      sum=sum+distance*distance+100*outside;
    }
    return sum;
  };
  for(let index=0;index<candidates.length;index++){
    const expanded:State[]=[];
    const complete=index===candidates.length-1;
    for(const state of beam)for(const c of candidates[index]){
      const kcal=state.totals[0]+c.kcal,grams=state.grams+c.grams;
      if(kcal>ceiling+1e-6||grams>massLimit)continue;
      const components=[...state.components,c];
      if(!isPracticalMeal(meal.slot,components,complete))continue;
      const totals=[kcal,state.totals[1]+c.protein,state.totals[2]+c.carbs,state.totals[3]+c.fat];
      expanded.push({components,totals,grams,cost:cost(totals,suffix[index])});
    }
    beam=expanded.sort((a,b)=>a.cost-b.cost).slice(0,100);
    if(!beam.length)return meal;
  }
  const best=beam[0];
  return {...meal,templateName:best.components.map(c=>c.foodItem.name).join(' و '),components:best.components,totalKcal:Math.round(best.totals[0]),totalProtein:round1(best.totals[1]),totalCarbs:round1(best.totals[2]),totalFat:round1(best.totals[3]),totalFiber:round1(best.components.reduce((n,c)=>n+c.fiber,0))};
}

/** Adjust complete Pro alternatives together against the worst-case daily
 * envelope. A valid result covers all combinations, not just paired menu rows. */
function rebalanceProfessionalMenusWithCatalog(engine:EngineCatalog,source:ProfessionalMenuSlot[],targets:MacroTargets,reference:Meal[],pools:ProfessionalMenuSlot[]=source,checkDeadline?:()=>void):ProfessionalMenuSlot[]|null {
  const slots=structuredClone(source),scale=menuTargetVector(targets);
  const anchors=new Map(reference.map(m=>[m.slot,m]));
  const dayCalories=reference.reduce((n,m)=>n+m.totalKcal,0);
  const score=()=>100*professionalMenuViolation(slots,targets)+slots.reduce((sum,s)=>{
    const base=anchors.get(s.slot)!;
    return sum+s.options.reduce((n,m)=>n+menuNutrients.reduce((v,k,i)=>v+Math.pow((m[k]-base[k])/Math.max(1,scale[i]),2),0),0)/s.options.length;
  },0);
  for(let pass=0;pass<10;pass++) {
    checkDeadline?.();
    if(professionalMenusFeasible(slots,targets))return slots;
    let changed=false;
    for(const slot of slots)for(let option=0;option<slot.options.length;option++) {
      checkDeadline?.();
      const template=engine.templatesById.get(slot.options[option].templateId.split('~')[0]);
      for(let index=0;index<slot.options[option].components.length;index++) {
        const original=slot.options[option],component=original.components[index];
        if(template&&fixedPortion(template,index,component.foodItem.id)!==undefined)continue;
        const rule=portionRuleFor(engine,component.foodItem),anchor=anchors.get(slot.slot)!;
        let best=original,bestScore=score();
        for(const units of professionalPortionCandidates(component.foodItem,rule)) {
          const candidate=mealWithReplacement(original,index,componentFromUnits(component.foodItem,units));
          if(candidate.totalKcal>professionalCalorieCeiling(anchor,targets,dayCalories)+1e-6||!isPracticalMeal(slot.slot,candidate.components)||mealMassGrams(candidate.components)>mealMassLimitGrams(slot.slot,anchor.totalKcal))continue;
          slot.options[option]=candidate;const cost=score();
          if(cost<bestScore-1e-12){best=candidate;bestScore=cost;}
        }
        slot.options[option]=best;if(best!==original)changed=true;
      }
    }
    // Move an entire slot together: min/max ties otherwise block coordinate
    // descent even when every alternative can take a legal compensating step.
    for(let index=0;index<slots.length;index++) {
      const slot=slots[index],other=professionalMenuBounds(slots.filter((_,i)=>i!==index));
      const limits={min:scale.map((t,k)=>t*(k===0?.95:.9)-other[k].min),max:scale.map((t,k)=>t*(k===0?1.03:1.1)-other[k].max)};
      const anchor=anchors.get(slot.slot)!;
      const previous=slot.options,before=score();
      slot.options=previous.map(m=>fitProfessionalMeal(engine,m,anchor,targets,limits,professionalCalorieCeiling(anchor,targets,dayCalories)));
      if(score()<before-1e-12)changed=true;else slot.options=previous;
    }
    if(!changed || pass===1)for(let index=0;index<slots.length;index++) {
      checkDeadline?.();
      const slot=slots[index],count=slot.options.length,other=professionalMenuBounds(slots.filter((_,i)=>i!==index));
      const limits={min:scale.map((t,k)=>t*(k===0?.95:.9)-other[k].min),max:scale.map((t,k)=>t*(k===0?1.03:1.1)-other[k].max)};
      const anchor=anchors.get(slot.slot)!,identity=professionalMenuIdentity;
      const candidates=[...new Map(pools[index].options.map(m=>[identity(m),m])).values()].map(m=>fitProfessionalMeal(engine,m,anchor,targets,limits,professionalCalorieCeiling(anchor,targets,dayCalories)));
      const previous=slot.options;
      const recipes=new Map([...candidates,...previous].map(meal=>[meal,describeProfessionalRecipe(meal)]));
      const recipeScore=()=>score()+professionalMenuVarietyPenalty(slot.options.map(meal=>recipes.get(meal)!),slot.slot);
      let best=previous,bestScore=recipeScore();
      for(const first of candidates.slice(0,24)) {
        const selected=[first],used=new Set([identity(first)]);
        while(selected.length<count){
          let choice:Meal|undefined,choiceScore=Infinity;
          for(const candidate of candidates){
            if(used.has(identity(candidate)))continue;
            slot.options=[...selected,candidate];const cost=recipeScore();
            if(cost<choiceScore-1e-12){choice=candidate;choiceScore=cost;}
          }
          if(!choice)break;selected.push(choice);used.add(identity(choice));
        }
        slot.options=selected;const cost=recipeScore();
        if(selected.length===count&&cost<bestScore-1e-12){best=selected;bestScore=cost;}
      }
      slot.options=best;if(best!==previous)changed=true;
    }
    if(!changed)break;
  }
  return professionalMenusFeasible(slots,targets)?slots:null;
}

/** Options for a printed Pro menu, solved with the same catalog, portions and
 * eligibility rules as the daily engine. Existing B2C generation is unchanged. */
// Recovery alternatives should not inherit the entire lunch/dinner protein graph.
function recoverySwapAllowed(original: FoodItem, replacement: FoodItem): boolean {
  if (original.id === 'chicken_breast') return false;
  if (original.id === 'egg_whole') return replacement.id === 'egg_white';
  if (original.swapGroup === 'egg') return false;
  return !['lean_beef', 'ground_beef_lean', 'grilled_fish'].includes(replacement.id) && replacement.swapGroup !== 'main_protein';
}

function getProfessionalMealOptionsWithCatalog(engine: EngineCatalog, base: Meal, preferences: DietaryPreferencesJson, workout: boolean, dailyTargets?:MacroTargets,referenceDayCalories?:number): Meal[] {
  const templates = engine.catalog.mealTemplates.filter(t => t.slot === base.slot && isTemplateEligible(engine, t, preferences, workout));
  const target = {kcal:base.totalKcal, protein:base.totalProtein, carbs:base.totalCarbs, fat:base.totalFat};
  const resolved = templates.flatMap(template => {
    try { return [buildMeal({slot:base.slot,template,resolved:resolveTemplate(engine,template,target)})]; }
    catch (error) {
      if (error instanceof Error && error.message.includes('Could not resolve template')) return [];
      throw error;
    }
  });
  const key = (meal:Meal) => meal.components.map(c=>c.foodItem.id).sort().join('|');
  const seen = new Set<string>();
  const alreadyFitted = new Set<Meal>();
  const options:Meal[] = [];
  const add = (meal:Meal) => {
    if(meal.totalKcal>professionalCalorieCeiling(base,dailyTargets,referenceDayCalories)||!isPracticalMeal(meal.slot,meal.components)||mealMassGrams(meal.components)>mealMassLimitGrams(meal.slot,target.kcal)||meal.components.some(c=>!isFoodAllowed(c.foodItem,preferences))||!professionalRecipeAllowed(meal.components.map(c=>c.foodItem)))return;
    const identity=professionalMenuIdentity(meal);
    if (!seen.has(identity)) { seen.add(identity); options.push(meal); }
  };
  add(base); resolved.forEach(add);
  if(!options.length&&base.slot!=='post_workout')throw new MealPlanGenerationError(base.slot,'ترکیب مجاز با اندازهٔ مناسب برای این وعده پیدا نشد.');
  // Pro-only expansion: use existing approved food links and the same exact
  // portion/eligibility gates. Never repeat a recipe to fill a count.
  // Two passes also permit two independent approved ingredient substitutions.
  for(let pass=0;pass<2 && options.length<80;pass++) {
    // A recipe that misses the calorie screen can still seed a valid approved
    // substitution. Screen completed alternatives, not their search ancestors.
    const ancestors = new Map<string, Meal>();
    for (const meal of [...options, ...resolved]) {
      const identity = key(meal);
      if (!ancestors.has(identity)) ancestors.set(identity, meal);
    }
    const frontier = [...ancestors.values()].slice(0, 80);
    for(const meal of frontier) {
      const template=engine.templatesById.get(meal.templateId.split('~')[0]);
      for(const [index,component] of meal.components.entries()) {
        if (meal.slot === 'post_workout' && meal.components.some(c => c.foodItem.id === 'egg_whole') && component.foodItem.role === 'starch') continue;
        if(template && meal.slot!=='post_workout' && fixedPortion(template,index,component.foodItem.id)!==undefined) continue;
        const replacements=meal.slot==='post_workout'
          ? getSubstitutesForWithCatalog(engine,component.foodItem.id).filter(f=>f.id!==component.foodItem.id&&f.role===component.foodItem.role&&recoverySwapAllowed(component.foodItem,f)&&isFoodAllowed(f,preferences)&&(isSwapAllowedForMeal(engine,f,meal.slot)||(['protein','starch'].includes(f.role)&&['lunch','dinner'].some(slot=>isSwapAllowedForMeal(engine,f,slot as MealSlot)))))
          : eligibleSwapFoods(engine,component.foodItem,component.foodItem.id,meal.slot,preferences);
        for(const food of replacements) {
          if(meal.components.some(c=>c.foodItem.id===food.id)) continue;
          const swap=buildSwapOption(engine,meal,index,food);
          if(swap.isEquivalent) {
            const next=swap.updatedMeal;
            add({...next,templateId:meal.templateId.split('~')[0]+'~'+key(next),templateName:next.components.map(c=>c.foodItem.name).join(' و ')});
          }
          // A whole alternative is solved again, never treated as an
          // equivalent component swap without checking its entire day envelope.
          if(template)try {
            const variant={...template,id:template.id+'~'+food.id+'-'+index,
              slots:template.slots.map((fill,j)=>({...fill,primaryFoodItemId:j===index?food.id:meal.components[j].foodItem.id,...(meal.slot==='post_workout'&&j===index?{dynamicUnits:true,fixedUnits:undefined}:{})}))};
            const next=buildMeal({slot:base.slot,template:variant,resolved:resolveTemplate(engine,variant,target)});
            add({...next,templateId:template.id+'~'+key(next),templateName:next.components.map(c=>c.foodItem.name).join(' و ')});
          }catch(error){if(!(error instanceof Error && error.message.includes('Could not resolve template')))throw error;}
          if(options.length>=80) break;
        }
        if(options.length>=80) break;
      }
      if(options.length>=80) break;
    }
  }
  if(dailyTargets && base.slot!=='post_workout') {
    // A complete specialist menu may include one complementary protein that
    // is already used in this meal context by the catalog. This is a new full
    // recipe, not a falsely "equivalent" ingredient swap.
    const contextFoods=new Set(engine.catalog.mealTemplates.filter(t=>t.slot===base.slot).flatMap(t=>t.slots.map(f=>f.primaryFoodItemId)));
    const proteins=engine.catalog.foods.filter(f=>(contextFoods.has(f.id)||f.swapAllowedMeals.includes(base.slot))&&f.role==='protein'&&isFoodAllowed(f,preferences)).sort((a,b)=>b.proteinPerUnit/Math.max(1,b.kcalPerUnit)-a.proteinPerUnit/Math.max(1,a.kcalPerUnit)).slice(0,6);
    const starters=[...resolved,...options.slice(0,20)];let added=0;
    for(const meal of starters){
      if(meal.components.filter(c=>c.foodItem.role==='protein').length>1)continue;
      const template=engine.templatesById.get(meal.templateId.split('~')[0]);if(!template)continue;
      for(const food of proteins){
        if(meal.components.some(c=>c.foodItem.id===food.id)||!professionalRecipeAllowed([...meal.components.map(c=>c.foodItem),food]))continue;
        const id=template.id+'~protein-'+food.id;
        const variant={...template,id,slots:[...meal.components.map((c,index)=>({...template.slots[index],role:c.foodItem.role,primaryFoodItemId:c.foodItem.id})),{role:food.role,primaryFoodItemId:food.id,dynamicUnits:true}]};
        try {
          const candidate=buildMeal({slot:base.slot,template:variant,resolved:resolveTemplate(engine,variant,target)});
          const next=fitProfessionalMeal(engine,candidate,base,dailyTargets,undefined,professionalCalorieCeiling(base,dailyTargets,referenceDayCalories));
          const fitted = {...next,templateId:template.id+'~'+key(next),templateName:next.components.map(c=>c.foodItem.name).join(' و ')};
          const before = options.length;
          add(fitted);
          if (options.length > before) {
            alreadyFitted.add(fitted);
            added++;
          }
        }catch(error){if(!(error instanceof Error&&error.message.includes('Could not resolve template')))throw error;}
        if(added>=40)break;
      }
      if(added>=40)break;
    }
  }
  const fitted=dailyTargets?options.map(meal=>alreadyFitted.has(meal) ? meal : fitProfessionalMeal(engine,meal,base,dailyTargets,undefined,professionalCalorieCeiling(base,dailyTargets,referenceDayCalories))):options;
  return fitted.sort((a,b)=>scoreTotals({kcal:a.totalKcal,protein:a.totalProtein,carbs:a.totalCarbs,fat:a.totalFat},target)-
    scoreTotals({kcal:b.totalKcal,protein:b.totalProtein,carbs:b.totalCarbs,fat:b.totalFat},target));
}

// A runtime engine owns an immutable snapshot and private indexes. No caller
// can change another engine's foods, portion rules or approved substitutions.
type OmitEngine<T> = T extends (engine: EngineCatalog, ...args: infer P) => infer R ? (...args: P) => R : never;

interface WeeklyMealDay {
  date: string;
  targets: MacroTargets;
  isWorkoutDay: boolean;
  lockedMeals?: Meal[];
}

type WeeklyMealContext = Pick<MealExperienceContext, 'mealStructure' | 'proteinBudgetPreference' | 'proteinPrices'>;

function generateMealWeek(
  generate: OmitEngine<typeof generateDailyMealPlanWithCatalog>, days: readonly WeeklyMealDay[], weightKg: number,
  preferences: DietaryPreferencesJson, context: WeeklyMealContext,
): DailyMealPlan[] {
  const timestamps = days.map(day => Date.parse(day.date + 'T00:00:00Z'));
  if (days.length < 1 || days.length > 7 || days.some((day, index) => !Number.isFinite(timestamps[index]) ||
    new Date(timestamps[index]).toISOString().slice(0, 10) !== day.date ||
    (index > 0 && timestamps[index] - timestamps[index - 1] !== 86_400_000))) {
    throw new RangeError('برنامهٔ هفتگی باید بین یک تا هفت تاریخ پیاپی داشته باشد.');
  }
  const previousWeek: MealHistoryItem[] = [];
  const templateUsesThisWeek = new Map<string, number>();
  // Count recorded meals across the entire horizon before selecting proposals.
  for (const { lockedMeals } of days) {
    for (const meal of lockedMeals ?? []) {
      const id = meal.templateId.split('~')[0];
      templateUsesThisWeek.set(id, (templateUsesThisWeek.get(id) ?? 0) + 1);
    }
  }
  return days.map(({ date, targets, isWorkoutDay, lockedMeals }) => {
    const plan = generate(targets, weightKg, preferences, isWorkoutDay, date, {
      ...context, lockedMeals, previousWeek, templateUsesThisWeek,
    });
    const lockedSlots = new Set(lockedMeals?.map(meal => meal.slot));
    for (const meal of plan.meals) {
      if (lockedSlots.has(meal.slot)) continue;
      const id = meal.templateId.split('~')[0];
      templateUsesThisWeek.set(id, (templateUsesThisWeek.get(id) ?? 0) + 1);
    }
    previousWeek.push(...historyOfMeals(plan.meals));
    return plan;
  });
}

export function createMealPlanEngine(source: NutritionCatalog, revision?: string | null) {
  const catalog = structuredClone(source);
  function freeze(value: object) {
    for (const child of Object.values(value)) {
      if (child && typeof child === 'object') freeze(child);
    }
    Object.freeze(value);
  }
  freeze(catalog);
  const neighbors = new Map<string, string[]>();
  const connect = (from: string, to: string) => {
    const links = neighbors.get(from);
    if (links) links.push(to);
    else neighbors.set(from, [to]);
  };
  for (const group of catalog.substitutes) {
    for (const target of group.substituteIds) connect(group.foodItemId, target);
    for (const target of group.substituteIds) connect(target, group.foodItemId);
  }
  const engine: EngineCatalog = {
    catalog, neighbors,
    foodsById: new Map(catalog.foods.map(food => [food.id, food])),
    templatesById: new Map(catalog.mealTemplates.map(template => [template.id, template])),
  };
  const generateDailyMealPlan: OmitEngine<typeof generateDailyMealPlanWithCatalog> = (...args) => {
    const plan = generateDailyMealPlanWithCatalog(engine, ...args);
    return revision ? { ...plan, nutritionContext: { revision, engineVersion: MEAL_POLICY_VERSION } } : plan;
  };
  return {
    getSubstitutesFor: getSubstitutesForWithCatalog.bind(null, engine),
    canUseProfessionalMeal(meal: Meal, workout: boolean): boolean {
      const template = engine.templatesById.get(meal.templateId.split('~')[0]);
      return Boolean(template && template.slot === meal.slot &&
        (workout ? !template.isRestDayOnly : meal.slot !== 'post_workout' && !template.isWorkoutDayOnly));
    },
    generateDailyMealPlan,
    generateWeeklyMealPlans(days: readonly WeeklyMealDay[], weightKg: number, preferences: DietaryPreferencesJson,
      context: WeeklyMealContext = {}) {
      return generateMealWeek(generateDailyMealPlan, days, weightKg, preferences, context);
    },
    getSwapCandidatesForComponent: getSwapCandidatesForComponentWithCatalog.bind(null, engine),
    getSwapOptionsForMeal: getSwapOptionsForMealWithCatalog.bind(null, engine),
    rebalanceMemberDay: rebalanceMemberDayWithCatalog.bind(null, engine),
    getMemberSwapOptions: getMemberSwapOptionsWithCatalog.bind(null, engine),
    swapComponentInMeal: swapComponentInMealWithCatalog.bind(null, engine),
    getProfessionalMealOptions: getProfessionalMealOptionsWithCatalog.bind(null, engine),
    rebalanceProfessionalMenus: rebalanceProfessionalMenusWithCatalog.bind(null,engine),
  };
}

export type MealPlanEngine = ReturnType<typeof createMealPlanEngine>;

// Compatibility for the standalone fixture scripts. Application entry points
// construct and pass their engine explicitly.
let legacyEngine: MealPlanEngine | null = null;
export function configureNutritionCatalog(catalog: NutritionCatalog) {
  legacyEngine = createMealPlanEngine(catalog);
}
export function clearNutritionCatalog() { legacyEngine = null; }
function fixtureEngine() {
  if (!legacyEngine) throw new NutritionCatalogNotLoadedError();
  return legacyEngine;
}
export const getSubstitutesFor = (...args: Parameters<MealPlanEngine["getSubstitutesFor"]>) => fixtureEngine().getSubstitutesFor(...args);
export const generateDailyMealPlan = (...args: Parameters<MealPlanEngine["generateDailyMealPlan"]>) => fixtureEngine().generateDailyMealPlan(...args);
export const getSwapCandidatesForComponent = (...args: Parameters<MealPlanEngine["getSwapCandidatesForComponent"]>) => fixtureEngine().getSwapCandidatesForComponent(...args);
export const getSwapOptionsForMeal = (...args: Parameters<MealPlanEngine["getSwapOptionsForMeal"]>) => fixtureEngine().getSwapOptionsForMeal(...args);
export const rebalanceMemberDay = (...args: Parameters<MealPlanEngine["rebalanceMemberDay"]>) => fixtureEngine().rebalanceMemberDay(...args);
export const getMemberSwapOptions = (...args: Parameters<MealPlanEngine["getMemberSwapOptions"]>) => fixtureEngine().getMemberSwapOptions(...args);
export const swapComponentInMeal = (...args: Parameters<MealPlanEngine["swapComponentInMeal"]>) => fixtureEngine().swapComponentInMeal(...args);
export const getProfessionalMealOptions = (...args: Parameters<MealPlanEngine["getProfessionalMealOptions"]>) => fixtureEngine().getProfessionalMealOptions(...args);
export const canUseProfessionalMeal = (...args: Parameters<MealPlanEngine['canUseProfessionalMeal']>) => fixtureEngine().canUseProfessionalMeal(...args);

export const rebalanceProfessionalMenus = (...args: Parameters<MealPlanEngine["rebalanceProfessionalMenus"]>) => fixtureEngine().rebalanceProfessionalMenus(...args);
