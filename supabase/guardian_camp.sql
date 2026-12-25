-- 錯字訓練營＋字靈（2026-12-22 Chuck 定案，評估文件 https://claude.ai/artifact/PYuSYtzsQrKsxey7yWTKHm ）
--
-- 「練熟」＝同一個字、同一種題型，**不同天**答對 3 次、中間沒有答錯（答錯就從 0 重數）。
-- 只看當天答對過沒，一天答對 10 次也只算 1 天，免得當下背起來隔天又忘。
-- 練熟了就不會再掉（mastered_at 一旦有值就留著）：大字靈只會長大、不會縮小。
--
-- 資料從 answer_events 來（觸發器），所以守塔、拔河、團戰、訓練營答的題都算，
-- 不用改 submit_answers。第一次套的時候會用舊的答題紀錄補算一次（最下面）。
-- 重複套沒關係：表、觸發器、函式都是 if not exists / or replace，補算只補還沒有的。

create table if not exists public.camp_mastery (
  student_id  uuid not null references public.students(id) on delete cascade,
  word_id     int  not null references public.words(id),
  skill       text not null check (skill in ('recognize','spell','listen')),
  ok_days     smallint not null default 0,   -- 連續答對的「天數」（中間答錯就歸零）
  last_ok_day date,                          -- 最後一次答對是哪天（臺灣時間）
  wrong       int not null default 0,        -- 總共答錯幾次（封印字靈：錯過的字）
  mastered_at timestamptz,                   -- 練熟的時間，有了就不會再拿掉
  primary key (student_id, word_id, skill)
);
alter table public.camp_mastery enable row level security;
drop policy if exists camp_mastery_own on public.camp_mastery;
create policy camp_mastery_own on public.camp_mastery for select using (student_id = public.current_student_id());

-- 一筆答題進來就更新
create or replace function public.camp_mastery_trg()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_day date := (new.at at time zone 'Asia/Taipei')::date;
begin
  insert into public.camp_mastery as m (student_id, word_id, skill, ok_days, last_ok_day, wrong, mastered_at)
  values (new.student_id, new.word_id, new.skill,
          case when new.correct then 1 else 0 end,
          case when new.correct then v_day end,
          case when new.correct then 0 else 1 end,
          null)
  on conflict (student_id, word_id, skill) do update set
    ok_days = case
      when not new.correct then 0
      when m.last_ok_day is not distinct from v_day then m.ok_days
      else least(m.ok_days + 1, 99) end,
    last_ok_day = case when new.correct then v_day end,   -- 答錯就重來，今天再答對算新的第 1 天
    wrong = m.wrong + case when new.correct then 0 else 1 end,
    mastered_at = coalesce(m.mastered_at, case
      when new.correct and m.last_ok_day is distinct from v_day and m.ok_days + 1 >= 3 then new.at end);
  return null;
end;
$$;
drop trigger if exists camp_mastery_on_answer on public.answer_events;
create trigger camp_mastery_on_answer after insert on public.answer_events
  for each row execute function public.camp_mastery_trg();

-- 自己的全部紀錄：[{w, s, d, e, m}]＝字、題型、連對天數、答錯次數、練熟了沒（1/0）
create or replace function public.camp_state()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_array(m.word_id, m.skill, m.ok_days, m.wrong,
                  case when m.mastered_at is null then 0 else 1 end,
                  -- 今天已經答對過了：今天再練也不會多一天，畫面要說「明天再來」
                  case when m.last_ok_day = (now() at time zone 'Asia/Taipei')::date then 1 else 0 end)), '[]'::jsonb)
    from public.camp_mastery m
   where m.student_id = public.current_student_id();
$$;

-- 每天第一次練完一輪：時光幣 +10（樂園帳本，source 一天一筆，重送不會重複給）
-- 回傳 {ok, coins}：coins＝這次真的給了幾枚（今天給過就是 0）
create or replace function public.camp_finish(p_session uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_me uuid := public.current_student_id(); v_day date := (now() at time zone 'Asia/Taipei')::date;
        v_n int; v_amt int := 10; v_new boolean := false;
begin
  if v_me is null then raise exception '請先登入學生帳號'; end if;
  -- 這一輪真的有答題（至少 5 題）才算練完
  select count(*) into v_n from public.answer_events
   where student_id = v_me and session_id = p_session and game_id = 'camp';
  if v_n < 5 or to_regclass('public.park_coin_ledger') is null then
    return jsonb_build_object('ok', v_n >= 5, 'coins', 0);
  end if;
  v_amt := public.guardian_rate('guardian_camp', 10);
  execute $q$
    insert into public.park_coin_ledger (student_id, source, amount, facility, note)
    values ($1, $2, $3, 'guardian', '守護異世界 訓練營 每日練習')
    on conflict (student_id, source) do nothing
    returning true $q$
  into v_new using v_me, 'guardian:camp:' || v_day, v_amt;
  return jsonb_build_object('ok', true, 'coins', case when v_new then v_amt else 0 end);
end;
$$;

grant execute on function public.camp_state() to authenticated, anon;
grant execute on function public.camp_finish(uuid) to authenticated, anon;

-- ---------------------------------------------------------------- 第一次套：用舊紀錄補算
-- 每個（學生、字、題型）依時間跑一遍：答錯歸零、不同天答對 +1、到 3 記練熟。
-- 只補 camp_mastery 還沒有的列，重套不會蓋掉觸發器記下來的新資料。
do $$
begin
  if exists (select 1 from public.camp_mastery limit 1) then return; end if;
  insert into public.camp_mastery (student_id, word_id, skill, ok_days, last_ok_day, wrong, mastered_at)
  with ev as (
    select student_id, word_id, skill, correct, at, (at at time zone 'Asia/Taipei')::date as d,
           -- 每答錯一次就開一個新的「段落」
           sum(case when correct then 0 else 1 end) over w as seg
      from public.answer_events
    window w as (partition by student_id, word_id, skill order by at, id)
  ), okd as (   -- 每個段落裡，每個答對的日子第一次答對的時間，排第幾天
    select student_id, word_id, skill, seg, d, min(at) as first_at,
           row_number() over (partition by student_id, word_id, skill, seg order by d) as n
      from ev where correct
     group by student_id, word_id, skill, seg, d
  ), last_seg as (
    select student_id, word_id, skill, max(seg) as seg, count(*) filter (where not correct) as wrong
      from ev group by student_id, word_id, skill
  ), okm as (  -- 最後一段的連續天數（用 join，不要逐列子查詢：正式庫有幾萬組字，逐列會慢到逾時）
    select student_id, word_id, skill, seg, max(n) as n, max(d) as d
      from okd group by student_id, word_id, skill, seg
  ), m3 as (    -- 哪一天第一次湊滿 3 天＝練熟時間
    select student_id, word_id, skill, min(first_at) as at
      from okd where n = 3 group by student_id, word_id, skill
  )
  select l.student_id, l.word_id, l.skill, least(coalesce(k.n, 0), 99), k.d, l.wrong, m3.at
    from last_seg l
    left join okm k on k.student_id = l.student_id and k.word_id = l.word_id and k.skill = l.skill and k.seg = l.seg
    left join m3 on m3.student_id = l.student_id and m3.word_id = l.word_id and m3.skill = l.skill;
end $$;
