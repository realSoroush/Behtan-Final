begin;

-- Keep these records referenced by past plans while removing them from new menus.
update public.meal_templates t
set is_active = false
where t.id in ('balanced_morning_snack_apple_oats_yogurt', 'balanced_afternoon_snack_apple_oats_yogurt')
   or exists (select 1 from public.meal_template_slots s
              where s.template_id = t.id and s.primary_food_item_id = 'mixed_nuts');

update public.food_substitutes set is_active = false
where food_item_id = 'mixed_nuts' or substitute_food_item_id = 'mixed_nuts';
update public.food_items set is_active = false where id = 'mixed_nuts';

update public.meal_templates set display_name = 'اوتمیل با شیر کم‌چرب و موز'
where id in ('balanced_morning_snack_banana_oats_milk', 'balanced_afternoon_snack_banana_oats_milk');

insert into public.meal_templates
  (id, slot, display_name, is_workout_day_only, is_rest_day_only, restricted_diet_only, is_active, sort_order)
values ('pw_eggs_potato', 'post_workout', 'تخم‌مرغ با سیب‌زمینی آب‌پز', true, false, false, true, 211);

insert into public.meal_template_slots (template_id, position, role, primary_food_item_id, dynamic_units, fixed_units)
values ('pw_eggs_potato', 0, 'protein', 'egg_whole', false, 2),
       ('pw_eggs_potato', 1, 'starch', 'boiled_potato', false, 1);

commit;
