-- KAI Portal — schema Supabase
-- Rulează o singură dată (SQL Editor sau conectorul Supabase).
-- Clientul intră fără cont, prin link secret (token). Designerul intră cu email + parolă.

create extension if not exists pgcrypto;
create extension if not exists pg_net;

-- ───────────── Tabele ─────────────
create table if not exists kai_admins (email text primary key);

create table if not exists kai_settings (key text primary key, value text);
-- chei: site_url (ex. https://user.github.io/kai-portal), supabase_url

create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  token text unique not null default encode(gen_random_bytes(9),'hex'),
  name text not null default 'Proiect nou',
  client text default '',
  address text default '',
  start date,
  deadline date,
  archived boolean default false,
  created_at timestamptz default now()
);

create table if not exists stages (
  project_id uuid references projects(id) on delete cascade,
  stage text not null check (stage in ('s1','s2a','s2b','s3')),
  start date, end_date date, approved_at date,
  primary key (project_id, stage)
);

create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  stage text not null check (stage in ('s1','s2a','s2b','s3')),
  room text not null default 'Altele',
  title text not null default '',
  path text not null,              -- cale în bucket-ul "renders"
  ct text default 'image/jpeg',
  ver int not null default 1,
  grp uuid not null,               -- toate versiunile aceleiași randări
  sort double precision not null default extract(epoch from now()),
  created_at timestamptz default now()
);
create index if not exists items_project on items(project_id);

create table if not exists feedback (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  item_id uuid references items(id) on delete cascade,
  stage text,
  kind text not null check (kind in ('approve','changes','note','stage')),
  text text default '',
  x real, y real,
  files jsonb not null default '[]',   -- [{path,name,type,size}] în bucket-ul "uploads"
  role text not null default 'client' check (role in ('client','designer')),
  author text default '',
  done boolean default false,
  created_at timestamptz default now()
);
create index if not exists feedback_project on feedback(project_id);

-- ───────────── Securitate ─────────────
create or replace function kai_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from kai_admins where lower(email) = lower(coalesce(auth.jwt()->>'email','')));
$$;

alter table kai_admins enable row level security;
alter table kai_settings enable row level security;
alter table projects enable row level security;
alter table stages enable row level security;
alter table items enable row level security;
alter table feedback enable row level security;

do $$ declare t text; begin
  foreach t in array array['kai_settings','projects','stages','items','feedback'] loop
    execute format('drop policy if exists admin_all on %I', t);
    execute format('create policy admin_all on %I for all to authenticated using (kai_is_admin()) with check (kai_is_admin())', t);
  end loop;
end $$;
drop policy if exists admin_read on kai_admins;
create policy admin_read on kai_admins for select to authenticated using (kai_is_admin());

-- Clientul NU citește tabelele direct; folosește doar funcțiile de mai jos, cu tokenul lui.
create or replace function kai_valid_token(t text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from projects where token = t and not archived);
$$;
grant execute on function kai_valid_token(text) to anon, authenticated;

create or replace function portal_get(t text) returns json
language plpgsql stable security definer set search_path = public as $$
declare p projects;
begin
  select * into p from projects where token = t and not archived;
  if p.id is null then return null; end if;
  return json_build_object(
    'project', json_build_object('id',p.id,'name',p.name,'client',p.client,'address',p.address,'start',p.start,'deadline',p.deadline),
    'stages', coalesce((select json_agg(s) from stages s where s.project_id = p.id),'[]'),
    'items',  coalesce((select json_agg(i order by i.sort) from items i where i.project_id = p.id),'[]'),
    'feedback', coalesce((select json_agg(json_build_object('id',f.id,'item_id',f.item_id,'stage',f.stage,'kind',f.kind,'text',f.text,'x',f.x,'y',f.y,'files',f.files,'role',f.role,'author',f.author,'done',f.done,'created_at',f.created_at) order by f.created_at) from feedback f where f.project_id = p.id),'[]')
  );
end $$;
grant execute on function portal_get(text) to anon, authenticated;

create or replace function portal_feedback(t text, p_item uuid, p_stage text, p_kind text, p_text text, p_x real, p_y real, p_files jsonb, p_author text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare pid uuid; st text; nid uuid; f jsonb;
begin
  select id into pid from projects where token = t and not archived;
  if pid is null then raise exception 'link invalid'; end if;
  if p_kind not in ('approve','changes','stage') then raise exception 'tip invalid'; end if;
  if p_item is not null then
    select stage into st from items where id = p_item and project_id = pid;
    if st is null then raise exception 'randare inexistentă'; end if;
  else
    st := p_stage;
    if st not in ('s1','s2a','s2b','s3') then raise exception 'etapă invalidă'; end if;
  end if;
  -- fișierele trebuie să fie în dosarul acestui proiect
  for f in select * from jsonb_array_elements(coalesce(p_files,'[]')) loop
    if split_part(f->>'path','/',1) <> t then raise exception 'fișier invalid'; end if;
  end loop;
  insert into feedback(project_id,item_id,stage,kind,text,x,y,files,role,author)
  values (pid,p_item,st,p_kind,left(coalesce(p_text,''),4000),p_x,p_y,coalesce(p_files,'[]'),'client',left(coalesce(p_author,''),80))
  returning id into nid;
  return nid;
end $$;
grant execute on function portal_feedback(text,uuid,text,text,text,real,real,jsonb,text) to anon, authenticated;

-- ───────────── Stocare fișiere ─────────────
-- renders: randările (doar designerul încarcă). uploads: fișierele clientului (voce, foto, video, PDF…).
insert into storage.buckets (id, name, public, file_size_limit)
values ('renders','renders', true, 52428800), ('uploads','uploads', true, 52428800)
on conflict (id) do nothing;

drop policy if exists kai_renders_admin on storage.objects;
create policy kai_renders_admin on storage.objects for all to authenticated
  using (bucket_id in ('renders','uploads') and kai_is_admin())
  with check (bucket_id in ('renders','uploads') and kai_is_admin());

drop policy if exists kai_uploads_client on storage.objects;
create policy kai_uploads_client on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'uploads' and kai_valid_token((storage.foldername(name))[1]));

-- ───────────── Notificări Telegram ─────────────
-- Tokenul botului și chat id-ul stau în Vault (criptate), nu în cod:
--   select vault.create_secret('<TOKEN>', 'telegram_bot_token');
--   select vault.create_secret('<CHAT_ID>', 'telegram_chat_id');
create or replace function kai_secret(n text) returns text
language sql stable security definer set search_path = public as $$
  select decrypted_secret from vault.decrypted_secrets where name = n limit 1;
$$;
revoke all on function kai_secret(text) from public, anon, authenticated;

create or replace function kai_esc(s text) returns text language sql immutable as $$
  select replace(replace(replace(coalesce(s,''),'&','&amp;'),'<','&lt;'),'>','&gt;');
$$;

create or replace function kai_notify() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  bot text := kai_secret('telegram_bot_token');
  chat text := kai_secret('telegram_chat_id');
  site text := (select value from kai_settings where key='site_url');
  sb text := (select value from kai_settings where key='supabase_url');
  p projects; it items; msg text; head text; f jsonb; url text; ftype text;
  stname text;
begin
  if new.role <> 'client' or bot is null or chat is null then return new; end if;
  select * into p from projects where id = new.project_id;
  if new.item_id is not null then select * into it from items where id = new.item_id; end if;
  stname := case new.stage when 's1' then 'Planuri' when 's2a' then 'Randări, etapa 1' when 's2b' then 'Randări, etapa 2' when 's3' then 'Proiect tehnic' else '' end;
  head := case new.kind when 'approve' then '✅ <b>Aprobat</b>' when 'changes' then '✏️ <b>Modificare cerută</b>' when 'stage' then '🏁 <b>Etapă aprobată</b>' else '💬' end;
  msg := head || E'\n<b>' || kai_esc(p.name) || '</b>' || coalesce(' · ' || kai_esc(p.address),'') || E'\n' || stname;
  if it.id is not null then msg := msg || ' · ' || kai_esc(it.room) || ' · ' || kai_esc(it.title) || ' (V' || it.ver || ')'; end if;
  if coalesce(new.author,'') <> '' then msg := msg || E'\nDe la: ' || kai_esc(new.author); end if;
  if coalesce(new.text,'') <> '' then msg := msg || E'\n\n«' || kai_esc(new.text) || '»'; end if;
  if new.x is not null then msg := msg || E'\n📍 punct marcat pe imagine'; end if;
  for f in select * from jsonb_array_elements(new.files) loop
    url := sb || '/storage/v1/object/public/uploads/' || (f->>'path');
    ftype := coalesce(f->>'type','');
    msg := msg || E'\n' || case when ftype like 'audio/%' then '🎤 ' when ftype like 'image/%' then '🖼 ' when ftype like 'video/%' then '🎬 ' else '📎 ' end
           || '<a href="' || url || '">' || kai_esc(coalesce(f->>'name','fișier')) || '</a>';
  end loop;
  if site is not null then
    msg := msg || E'\n\n<a href="' || site || '/admin.html#p=' || p.id || coalesce('&i=' || new.item_id,'') || '">Deschide în portal</a>';
  end if;
  perform net.http_post(
    url := 'https://api.telegram.org/bot' || bot || '/sendMessage',
    body := jsonb_build_object('chat_id', chat, 'text', msg, 'parse_mode', 'HTML', 'disable_web_page_preview', true),
    headers := '{"Content-Type":"application/json"}'::jsonb);
  -- pozele atașate vin și ca imagini în Telegram
  for f in select * from jsonb_array_elements(new.files) loop
    if coalesce(f->>'type','') in ('image/jpeg','image/png','image/webp') then
      perform net.http_post(
        url := 'https://api.telegram.org/bot' || bot || '/sendPhoto',
        body := jsonb_build_object('chat_id', chat, 'photo', sb || '/storage/v1/object/public/uploads/' || (f->>'path')),
        headers := '{"Content-Type":"application/json"}'::jsonb);
    end if;
  end loop;
  return new;
exception when others then
  return new; -- o problemă la Telegram nu blochează comentariul clientului
end $$;

drop trigger if exists kai_notify_tg on feedback;
create trigger kai_notify_tg after insert on feedback for each row execute function kai_notify();

-- ───────────── Setări KAI ─────────────
insert into kai_settings(key,value) values
  ('site_url','https://simiongabriela75-collab.github.io/kai-portal'),
  ('supabase_url','https://ltbeejaczyfnrscwfupi.supabase.co')
on conflict (key) do update set value = excluded.value;
insert into kai_admins(email) values ('simiongabriela75@gmail.com') on conflict do nothing;
