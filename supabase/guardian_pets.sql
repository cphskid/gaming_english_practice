-- 寵物上戰場（2026-12-24，Chuck「開工吧」；設計見評估文件「一之二」）。
-- 守護異世界讀寵物島的夥伴：哪幾隻、叫什麼、長到第幾階段（跟寵物島同一個 park_pet_stage）。
-- 只讀，不改寵物島任何資料。樂園那邊沒有寵物表（只有守護自己的資料庫）時回空陣列。
create or replace function public.guardian_pets()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_me uuid := public.current_student_id(); v jsonb;
begin
  if v_me is null or to_regclass('public.park_pets') is null then return '[]'::jsonb; end if;
  execute $q$
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', p.id, 'species', p.species, 'name', p.name,
             'stage', public.park_pet_stage(p.xp), 'resting', coalesce(p.resting, false),
             -- 點心加成（12/25 Chuck：選夥伴要看得到有沒有點心加成）：還沒過期才給
             'buff', case when p.buff_until > now() then p.buff end,
             'buffUntil', case when p.buff_until > now() then p.buff_until end)
           order by p.active desc, p.xp desc), '[]'::jsonb)
      from public.park_pets p where p.student_id = $1 $q$
  into v using v_me;
  return v;
end;
$$;
grant execute on function public.guardian_pets() to authenticated, anon;
