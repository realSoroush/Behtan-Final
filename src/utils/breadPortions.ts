import type { MealComponent } from '../types/index.ts';

// Household estimates from the bread portions in the legacy exchange table.
const gramsPerPalm = new Map([['sangak_bread', 30], ['barbari_bread', 30]]);
const fa = (value: number) => value.toLocaleString('fa-IR', { maximumFractionDigits: 1 });

export function breadPalmMeasure({ foodItem, grams }: MealComponent): string | undefined {
  const reference = gramsPerPalm.get(foodItem.id);
  return reference && grams > 0 ? `حدود ${fa(grams / reference)} کف دست بدون انگشت` : undefined;
}

// Reference slice in the current catalog: 30g with 12g carbohydrate.
// Densities come from the catalog (Sangak) and the legacy exchange table (Barbari).
export const breadExchangeNote = `جانشین تقریبی بر اساس کربوهیدرات: ۱ برش نان تست سبوس‌دار (${fa(30)} گرم) ≈ ${fa(Math.round(12 * 50 / 28.7))} گرم نان سنگک یا ${fa(Math.round(12 * 30 / 15))} گرم نان بربری. اندازهٔ کف دست تقریبی است و گرم ملاک برنامه است.`;
