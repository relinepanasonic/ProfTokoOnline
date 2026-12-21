-- 0142_rollup_slice_sargable.sql
-- refresh_dashboard_rollup_slice / refresh_ads_rollup_slice filtered sales_rows with "col IS NOT DISTINCT FROM p_x",
-- which a btree index cannot use: one store/week slice scanned the whole client+source (5 s per query, ~40 s per
-- slice, so the weekly-report rebuild always timed out). Rewrite each predicate as
-- "(col = p_x OR (p_x IS NULL AND col IS NULL))" (same meaning) and force a custom plan so the constant is seen and
-- sales_rows_slice_idx is used. akstronik Week 1: 40 s -> 0.6 s, identical rows.
do $$
declare f text; d text;
begin
  foreach f in array array['refresh_dashboard_rollup_slice(uuid,text,integer,text,text,text)','refresh_ads_rollup_slice(uuid,integer,text,text,text)'] loop
    d := pg_get_functiondef(f::regprocedure);
    d := regexp_replace(d, '([A-Za-z_][\w.]*)\s+is not distinct from\s+(p_\w+)', '(\1 = \2 or (\2 is null and \1 is null))', 'g');
    if position('plan_cache_mode' in d) = 0 then
      d := replace(d, E'\nAS $function$', E'\n SET plan_cache_mode TO ''force_custom_plan''\nAS $function$');
    end if;
    execute d;
  end loop;
end $$;
