begin;

-- Expose only the migration identifier to the existing service-role diagnostic.
-- Manually applied SQL may have no Supabase CLI history. This migration's own
-- marker remains available even when history is missing or incomplete.
create function public.pro_service_schema_version() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  installed text;
begin
  if pg_catalog.to_regclass('supabase_migrations.schema_migrations') is not null then
    execute 'select max(version::text) from supabase_migrations.schema_migrations where version::text ~ ''^[0-9]{14}$'''
      into installed;
  end if;
  return greatest('20261207134000', installed);
end;
$$;

revoke all on function public.pro_service_schema_version() from public, anon, authenticated;
grant execute on function public.pro_service_schema_version() to service_role;
-- A whole-food dinner uses the same catalog ingredients and allergy rules.
insert into public.meal_templates
  (id, slot, display_name, is_workout_day_only, is_rest_day_only, restricted_diet_only, is_active, sort_order)
values ('dn_eggs_potato_salad', 'dinner', 'تخم‌مرغ، سیب‌زمینی آب‌پز و سالاد', false, false, false, true, 212);

insert into public.meal_template_slots (template_id, position, role, primary_food_item_id, dynamic_units, fixed_units)
values ('dn_eggs_potato_salad', 0, 'protein', 'egg_whole', true, null),
       ('dn_eggs_potato_salad', 1, 'starch', 'boiled_potato', true, null),
       ('dn_eggs_potato_salad', 2, 'vegetable', 'mixed_salad', false, 1);

notify pgrst, 'reload schema';
commit;
