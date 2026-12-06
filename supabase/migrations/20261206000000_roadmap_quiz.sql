-- Lesson IDs and quiz versions come from the canonical Markdown/YAML at API startup.
-- Text IDs intentionally remain valid in historical rows when a lesson is removed from the map.
create table public.user_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  lesson_id text not null check (lesson_id ~ '^[a-z0-9-]+$'),
  quiz_version text not null check (quiz_version ~ '^[0-9a-f]{64}$'),
  attempt_count integer not null check (attempt_count > 0),
  remaining_count integer not null check (remaining_count >= 0),
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  latest_answers jsonb not null check (jsonb_typeof(latest_answers) = 'object'),
  primary key (user_id, lesson_id),
  check ((completed_at is not null) = (remaining_count = 0))
);

create table public.quiz_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  lesson_id text not null check (lesson_id ~ '^[a-z0-9-]+$'),
  id uuid not null unique default gen_random_uuid(),
  quiz_version text not null check (quiz_version ~ '^[0-9a-f]{64}$'),
  based_on integer not null check (based_on >= 0),
  picks jsonb not null check (jsonb_typeof(picks) = 'array' and jsonb_array_length(picks) > 0),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '30 minutes'),
  primary key (user_id, lesson_id),
  check (expires_at > created_at)
);

create table public.quiz_attempts (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  lesson_id text not null check (lesson_id ~ '^[a-z0-9-]+$'),
  quiz_version text not null check (quiz_version ~ '^[0-9a-f]{64}$'),
  attempt_no integer not null check (attempt_no > 0),
  created_at timestamptz not null default clock_timestamp(),
  -- The ordered set of graded answers and review text is immutable, even if the bank changes.
  answers jsonb not null check (jsonb_typeof(answers) = 'array' and jsonb_array_length(answers) > 0),
  unique (user_id, lesson_id, attempt_no)
);

alter table public.user_progress enable row level security;
alter table public.quiz_sessions enable row level security;
alter table public.quiz_attempts enable row level security;
revoke all on public.user_progress, public.quiz_sessions, public.quiz_attempts from public, anon, authenticated, service_role;
grant select on public.user_progress, public.quiz_sessions, public.quiz_attempts to service_role;

create function public.issue_quiz_session(
  in_user uuid, in_lesson text, in_version text, in_attempt_count integer, in_picks jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  current_attempt_count integer;
  session public.quiz_sessions%rowtype;
begin
  -- Issuance and submission serialize writes to the same learner and lesson, even before progress exists.
  perform pg_advisory_xact_lock(hashtextextended(in_user::text || '/' || in_lesson, 0));
  select attempt_count into current_attempt_count from public.user_progress
    where user_id = in_user and lesson_id = in_lesson;
  if coalesce(current_attempt_count, 0) <> in_attempt_count then
    return null;
  end if;

  select * into session from public.quiz_sessions where user_id = in_user and lesson_id = in_lesson;
  if not found or session.based_on <> in_attempt_count or session.quiz_version <> in_version
      or session.expires_at <= clock_timestamp() then
    insert into public.quiz_sessions (user_id, lesson_id, quiz_version, based_on, picks)
      values (in_user, in_lesson, in_version, in_attempt_count, in_picks)
      on conflict (user_id, lesson_id) do update
      set id = excluded.id, quiz_version = excluded.quiz_version, based_on = excluded.based_on,
          picks = excluded.picks, created_at = excluded.created_at, expires_at = excluded.expires_at
      returning * into session;
  end if;
  return jsonb_build_object('id', session.id, 'quiz_version', session.quiz_version,
    'picks', session.picks, 'expires_at', session.expires_at);
end;
$$;

create function public.submit_quiz_attempt(
  in_user uuid, in_lesson text, in_session uuid, in_version text, in_topics text[], in_answers jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  session public.quiz_sessions%rowtype;
  attempt public.quiz_attempts%rowtype;
  progress public.user_progress%rowtype;
  latest jsonb;
  remaining integer;
  completed timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(in_user::text || '/' || in_lesson, 0));

  select * into attempt from public.quiz_attempts
    where id = in_session and user_id = in_user and lesson_id = in_lesson;
  if found then
    -- A retried submission may arrive after a fresh session replaced the original row.
    if (select jsonb_agg(a->'choice' order by pos) from jsonb_array_elements(attempt.answers) with ordinality as old(a, pos))
       is distinct from
       (select jsonb_agg(a->'choice' order by pos) from jsonb_array_elements(in_answers) with ordinality as new(a, pos)) then
      raise exception using errcode = 'P4101', message = 'Session already submitted';
    end if;
    return to_jsonb(attempt);
  end if;

  select * into session from public.quiz_sessions
    where id = in_session and user_id = in_user and lesson_id = in_lesson;
  if not found then
    raise exception using errcode = 'P4102', message = 'Session not found';
  end if;
  select * into progress from public.user_progress where user_id = in_user and lesson_id = in_lesson;
  if session.expires_at <= clock_timestamp() or session.quiz_version <> in_version
     or session.based_on <> coalesce(progress.attempt_count, 0) then
    raise exception using errcode = 'P4100', message = 'Stale session';
  end if;

  if in_topics is null or cardinality(in_topics) = 0 or in_answers is null
     or jsonb_typeof(in_answers) <> 'array' then
    raise exception using errcode = 'P4103', message = 'Missing answers';
  end if;
  if jsonb_array_length(session.picks) <> jsonb_array_length(in_answers)
     or jsonb_array_length(in_answers) <> (select count(distinct a->>'topic') from jsonb_array_elements(in_answers) as items(a))
     or exists (
       select 1 from jsonb_array_elements(in_answers) with ordinality as items(a, pos)
       join jsonb_array_elements(session.picks) with ordinality as expected(p, pick_pos) on pos = pick_pos
       where a->'topic' is distinct from p->'topic' or a->'variant' is distinct from p->'variant'
          or (a->>'topic' = any(in_topics)) is distinct from true
          or case
               when jsonb_typeof(a->'choice') = 'number' and (a->>'choice') ~ '^[0-9]+$'
                 and jsonb_typeof(a->'correctChoice') = 'number' and (a->>'correctChoice') ~ '^[0-9]+$'
                 and jsonb_typeof(a->'choices') = 'array'
               then (a->>'choice')::numeric >= jsonb_array_length(a->'choices')
                 or (a->>'correctChoice')::numeric >= jsonb_array_length(a->'choices')
                 or a->'correct' is distinct from to_jsonb(a->'choice' = a->'correctChoice')
               else true
             end
     ) then
    raise exception using errcode = 'P4103', message = 'Answers do not match issued questions';
  end if;

  insert into public.quiz_attempts (id, user_id, lesson_id, quiz_version, attempt_no, answers)
    values (in_session, in_user, in_lesson, in_version, session.based_on + 1, in_answers)
    returning * into attempt;

  latest := case when progress.quiz_version = in_version then progress.latest_answers else '{}'::jsonb end;
  latest := latest || (select jsonb_object_agg(a->>'topic', jsonb_build_object(
      'topic', a->'topic', 'variant', a->'variant', 'choice', a->'choice', 'correct', a->'correct'))
    from jsonb_array_elements(in_answers) as items(a));
  select count(*) into remaining from unnest(in_topics) as all_topics(topic)
    where latest->topic->'correct' is distinct from 'true'::jsonb;
  completed := coalesce(progress.completed_at, case when remaining = 0 then attempt.created_at end);

  insert into public.user_progress (user_id, lesson_id, quiz_version, attempt_count, remaining_count,
      completed_at, updated_at, latest_answers)
    values (in_user, in_lesson, in_version, attempt.attempt_no, case when completed is null then remaining else 0 end,
      completed, attempt.created_at, latest)
    on conflict (user_id, lesson_id) do update
    set quiz_version = excluded.quiz_version, attempt_count = excluded.attempt_count,
        remaining_count = excluded.remaining_count, completed_at = excluded.completed_at,
        updated_at = excluded.updated_at, latest_answers = excluded.latest_answers;

  return to_jsonb(attempt);
end;
$$;

revoke all on function public.issue_quiz_session(uuid, text, text, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.submit_quiz_attempt(uuid, text, uuid, text, text[], jsonb) from public, anon, authenticated, service_role;
grant execute on function public.issue_quiz_session(uuid, text, text, integer, jsonb) to service_role;
grant execute on function public.submit_quiz_attempt(uuid, text, uuid, text, text[], jsonb) to service_role;
