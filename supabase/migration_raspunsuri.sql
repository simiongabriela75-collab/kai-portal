-- Răspunsuri la comentarii (fir de discuție pe fiecare randare)
alter table feedback add column if not exists parent uuid references feedback(id) on delete cascade;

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
    'feedback', coalesce((select json_agg(json_build_object('id',f.id,'item_id',f.item_id,'stage',f.stage,'kind',f.kind,'text',f.text,'x',f.x,'y',f.y,'files',f.files,'role',f.role,'author',f.author,'done',f.done,'parent',f.parent,'created_at',f.created_at) order by f.created_at) from feedback f where f.project_id = p.id),'[]')
  );
end $$;

drop function if exists portal_feedback(text,uuid,text,text,text,real,real,jsonb,text);
create or replace function portal_feedback(t text, p_item uuid, p_stage text, p_kind text, p_text text, p_x real, p_y real, p_files jsonb, p_author text, p_parent uuid default null)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare pid uuid; st text; nid uuid; f jsonb;
begin
  select id into pid from projects where token = t and not archived;
  if pid is null then raise exception 'link invalid'; end if;
  if p_kind not in ('approve','changes','stage','note') then raise exception 'tip invalid'; end if;
  if p_kind = 'note' and p_parent is null then raise exception 'răspunsul trebuie legat de un comentariu'; end if;
  if p_item is not null then
    select stage into st from items where id = p_item and project_id = pid;
    if st is null then raise exception 'randare inexistentă'; end if;
  else
    st := p_stage;
    if st not in ('s1','s2a','s2b','s3') then raise exception 'etapă invalidă'; end if;
  end if;
  if p_parent is not null and not exists (select 1 from feedback where id = p_parent and project_id = pid and item_id is not distinct from p_item) then
    raise exception 'comentariu inexistent';
  end if;
  for f in select * from jsonb_array_elements(coalesce(p_files,'[]')) loop
    if split_part(f->>'path','/',1) <> t then raise exception 'fișier invalid'; end if;
  end loop;
  insert into feedback(project_id,item_id,stage,kind,text,x,y,files,role,author,parent)
  values (pid,p_item,st,p_kind,left(coalesce(p_text,''),4000),case when p_parent is null then p_x end,case when p_parent is null then p_y end,coalesce(p_files,'[]'),'client',left(coalesce(p_author,''),80),p_parent)
  returning id into nid;
  return nid;
end $$;
grant execute on function portal_feedback(text,uuid,text,text,text,real,real,jsonb,text,uuid) to anon, authenticated;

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
  head := case new.kind when 'approve' then '✅ <b>Aprobat</b>' when 'changes' then '✏️ <b>Modificare cerută</b>' when 'stage' then '🏁 <b>Etapă aprobată</b>' when 'note' then '💬 <b>Răspuns de la client</b>' else '💬' end;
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
