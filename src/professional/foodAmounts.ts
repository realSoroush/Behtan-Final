import type { FoodItem, MealComponent } from '../types/index.ts';
import { foodPreparationState } from '../utils/foodReference.ts';
import { breadPalmMeasure } from '../utils/breadPortions.ts';
const basisLabels = { raw: 'خام', cooked: 'پخته', dry: 'خشک', ready: 'آماده مصرف' };

export function foodWeightBasis(food: FoodItem): string | undefined {
  const state = foodPreparationState(food);
  return state && basisLabels[state];
}

export function professionalFoodAmount(component: MealComponent): string {
  const {foodItem: food, grams, units} = component;
  const format = (value: number) => value.toLocaleString('fa-IR', { maximumFractionDigits: 2 });
  const basis = foodWeightBasis(food);
  const unit = food.unitLabel.trim();
  const measures: string[] = [];
  if (basis && basis !== 'آماده مصرف' && !food.name.includes(basis)) measures.push(`وزن ${basis}`);
  if (unit && !['گرم', 'g', 'gram'].includes(unit)) {
    const label = food.id === 'olive_oil' && unit === 'قاشق' && food.gramsPerUnit === 14 ? 'قاشق غذاخوری' : unit;
    measures.push(`${format(units)} ${label}`);
  }
  const palms = breadPalmMeasure(component);
  if (palms) measures.push(palms);
  return `${format(grams)} گرم${measures.length ? ` (${measures.join('، ')})` : ''}`;
}
