-- ============================================================
-- Workshops Conecta: inscrição, comprovativos, envios e newsletter
-- Regra geral: o visitante (anon) não tem NENHUM acesso a tabelas,
-- funções ou ficheiros. Só as Edge Functions (service_role) escrevem.
-- Os membros (authenticated) só lêem, conforme o papel e com segundo factor.
-- ============================================================

create schema if not exists privado;
revoke all on schema privado from public;

-- ---------- Membros da equipa ----------
create table public.membros (
  id         uuid primary key references auth.users (id) on delete cascade,
  nome       text not null check (char_length(nome) between 2 and 120),
  papeis     text[] not null default '{}'
             check (papeis <@ array['administrador','mensagens','financeiro']),
  activo     boolean not null default true,
  criado_em  timestamptz not null default now()
);

-- ---------- Workshops ----------
-- Os dados públicos são copiados de data/site.json (o painel actual continua
-- a ser o único sítio onde se editam). Os restantes preenchem-se aqui.
create table public.workshops (
  id             text primary key check (id ~ '^ws[0-9]{1,3}$'),
  numero         integer not null,
  tema           text not null,
  orador         text not null default '',
  data           date,
  hora_inicio    time,
  hora_fim       time,
  inscricoes_abertas boolean not null default false,
  valor_minimo   integer not null default 0 check (valor_minimo >= 0),
  sincronizado_em timestamptz,
  -- usados na confirmação; sem eles a mensagem fica em espera
  edicao         text,
  moderacao      text,
  formato        text,
  participacao   text,
  hora_entrada   time
);

-- Dados da reunião: separados, porque nem todos os papéis os podem ver
create table public.workshop_acesso (
  workshop_id text primary key references public.workshops (id) on delete cascade,
  link        text,
  id_reuniao  text,
  senha       text,
  gravacao    text
);

-- ---------- Inscrições ----------
create table public.inscricoes (
  id           uuid primary key default gen_random_uuid(),
  pedido_id    uuid not null unique,          -- repetir o mesmo pedido não duplica
  workshop_id  text not null references public.workshops (id),
  nome         text not null check (char_length(nome) between 3 and 120 and nome !~ '[<>[:cntrl:]]'),
  genero       text not null check (genero in ('feminino','masculino')),
  telefone     text not null check (telefone ~ '^\+[1-9][0-9]{7,14}$'
               and (telefone !~ '^\+244' or telefone ~ '^\+2449[0-9]{8}$')),
  provincia    text check (provincia in (
    'Bengo','Benguela','Bié','Cabinda','Cuando','Cuanza Norte','Cuanza Sul',
    'Cubango','Cunene','Huambo','Huíla','Icolo e Bengo','Luanda','Lunda Norte',
    'Lunda Sul','Malanje','Moxico','Moxico Leste','Namibe','Uíge','Zaire')),
  pais         text not null default 'Angola'
               check (char_length(pais) between 2 and 80 and pais !~ '[<>[:cntrl:]]'),
  canal        text not null check (canal in ('whatsapp','email')),
  email        text check (email = lower(email) and char_length(email) <= 254
                           and email ~ '^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$'),
  origem       text check (origem ~ '^[a-z0-9_-]{1,40}$'),
  consentimento_em     timestamptz not null default now(),
  consentimento_versao text not null,
  participou   boolean,
  cancelada_em timestamptz,
  criado_em    timestamptz not null default now(),
  check ((pais = 'Angola') = (provincia is not null)),
  check (canal <> 'email' or email is not null)
);
-- Um telefone, uma inscrição por workshop. As canceladas não contam.
create unique index inscricao_unica on public.inscricoes (workshop_id, telefone)
  where cancelada_em is null;

-- ---------- Contribuições (só existe linha para quem respondeu «Sim») ----------
create table public.contribuicoes (
  inscricao_id     uuid primary key references public.inscricoes (id) on delete cascade,
  valor_declarado  integer not null check (valor_declarado between 1 and 10000000),
  estado           text not null default 'por_comprovar'
                   check (estado in ('por_comprovar','com_comprovativo','confirmada','recusada')),
  valor_confirmado integer check (valor_confirmado >= 0),
  confirmado_por   uuid references public.membros (id),
  confirmado_em    timestamptz,
  criado_em        timestamptz not null default now(),
  check (estado <> 'confirmada' or (valor_confirmado is not null and confirmado_em is not null))
);

-- ---------- Comprovativos (o ficheiro está no armazenamento privado) ----------
create table public.comprovativos (
  id           uuid primary key default gen_random_uuid(),
  inscricao_id uuid references public.inscricoes (id) on delete set null,
  workshop_id  text not null references public.workshops (id),
  caminho      text not null unique,
  tipo         text check (tipo in ('image/jpeg','image/png','image/webp','application/pdf')),
  tamanho      integer check (tamanho between 1 and 5242880),
  criado_em    timestamptz not null default now(),
  ligado_em    timestamptz,
  apagado_em   timestamptz,     -- o ficheiro foi apagado; o registo mantém-se
  apagado_por  uuid references public.membros (id)
);
create index on public.comprovativos (inscricao_id);

-- ---------- Envios ----------
create table public.envios (
  id           uuid primary key default gen_random_uuid(),
  inscricao_id uuid not null references public.inscricoes (id) on delete cascade,
  modelo       text not null check (modelo in ('confirmacao_inscricao','link_acesso',
               'lembrete_workshop','certificado_disponivel','alteracao_workshop')),
  referencia   text not null default '',   -- distingue, por exemplo, duas alterações
  canal        text not null check (canal in ('whatsapp','email')),
  estado       text not null default 'pendente'
               check (estado in ('em_espera','pendente','a_enviar','enviado','entregue','lido','falhou')),
  tentativas   integer not null default 0,
  proxima_em   timestamptz not null default now(),
  reservado_em timestamptz,               -- detecta envios interrompidos a meio
  id_externo   text unique,
  erro         text,
  enviado_em   timestamptz,
  criado_em    timestamptz not null default now(),
  -- a mesma mensagem nunca sai duas vezes para a mesma pessoa
  constraint envio_unico unique (inscricao_id, modelo, referencia)
);
create index on public.envios (proxima_em) where estado = 'pendente';

-- ---------- Newsletter ----------
create table public.newsletter (
  id             uuid primary key default gen_random_uuid(),
  nome           text not null check (char_length(nome) between 2 and 120 and nome !~ '[<>[:cntrl:]]'),
  email          text not null unique check (email = lower(email) and char_length(email) <= 254
                   and email ~ '^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$'),
  origem         text not null check (origem in ('home','inscricao')),
  estado         text not null default 'por_confirmar'
                 check (estado in ('por_confirmar','activa','cancelada')),
  codigo_cancelar uuid not null unique default gen_random_uuid(),
  criado_em      timestamptz not null default now(),
  cancelada_em   timestamptz
);

-- ---------- Uso interno ----------
create table public.definicoes (
  chave text primary key,
  valor jsonb not null
);
insert into public.definicoes values
  ('whatsapp_ligado', 'false'),   -- só passa a true depois da T1
  ('email_ligado', 'false'),      -- só passa a true depois do teste com a equipa
  ('email_maximo_diario', '80');  -- a conta Resend (100/dia) é partilhada com a Academia

-- Contadores contra abusos. A chave é um resumo cifrado (HMAC), nunca o IP.
create table public.limites (
  chave    text not null,
  janela   timestamptz not null,
  contagem integer not null default 0,
  primary key (chave, janela)
);

create table public.registo_de_accoes (
  id        bigint generated always as identity primary key,
  membro_id uuid references public.membros (id),
  accao     text not null,
  alvo      text,
  detalhes  jsonb,
  criado_em timestamptz not null default now()
);

-- ============================================================
-- Funções (só service_role as pode executar)
-- ============================================================

-- Conta um pedido e diz se ainda está dentro do limite
create function public.consumir_limite(p_chave text, p_maximo integer, p_segundos integer)
returns boolean language sql volatile set search_path = '' as $$
  insert into public.limites as l (chave, janela, contagem)
  values (p_chave,
          to_timestamp(floor(extract(epoch from now()) / p_segundos) * p_segundos), 1)
  on conflict (chave, janela) do update set contagem = l.contagem + 1
  returning contagem <= p_maximo;
$$;

-- Grava tudo ou nada: inscrição, contribuição, ligação ao comprovativo e envio.
create function public.registar_inscricao(p jsonb)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  w      public.workshops;
  i      public.inscricoes;
  v_valor integer := (p->>'valor')::integer;
  v_comp uuid := (p->>'comprovativo_id')::uuid;
begin
  -- Repetição do mesmo pedido (rede lenta): devolve o sucesso já obtido
  select * into i from public.inscricoes where pedido_id = (p->>'pedido_id')::uuid;
  if found then
    return jsonb_build_object('estado', 'ok', 'id', i.id, 'repetido', true);
  end if;

  select * into w from public.workshops where id = p->>'workshop_id';
  if not found or not w.inscricoes_abertas then
    return jsonb_build_object('estado', 'encerradas');
  end if;
  if w.valor_minimo > 0 and (v_valor is null or v_valor < w.valor_minimo) then
    return jsonb_build_object('estado', 'valor_minimo', 'valor', w.valor_minimo);
  end if;
  if w.valor_minimo > 0 and v_comp is null then
    return jsonb_build_object('estado', 'falta_comprovativo');
  end if;
  if v_comp is not null and v_valor is null then
    return jsonb_build_object('estado', 'falta_valor');
  end if;

  insert into public.inscricoes (pedido_id, workshop_id, nome, genero, telefone,
    provincia, pais, canal, email, origem, consentimento_versao)
  values ((p->>'pedido_id')::uuid, w.id, p->>'nome', p->>'genero', p->>'telefone',
    p->>'provincia', coalesce(p->>'pais', 'Angola'), p->>'canal', p->>'email',
    p->>'origem', p->>'consentimento_versao')
  on conflict do nothing
  returning * into i;

  if not found then
    -- dois envios do mesmo pedido ao mesmo tempo, ou número já inscrito
    select * into i from public.inscricoes where pedido_id = (p->>'pedido_id')::uuid;
    if found then
      return jsonb_build_object('estado', 'ok', 'id', i.id, 'repetido', true);
    end if;
    return jsonb_build_object('estado', 'ja_inscrito');
  end if;

  if v_valor is not null then
    insert into public.contribuicoes (inscricao_id, valor_declarado, estado)
    values (i.id, v_valor,
            case when v_comp is null then 'por_comprovar' else 'com_comprovativo' end);
  end if;

  if v_comp is not null then
    update public.comprovativos
       set inscricao_id = i.id, ligado_em = now(),
           tipo = p->>'comprovativo_tipo', tamanho = (p->>'comprovativo_tamanho')::integer
     where id = v_comp and workshop_id = w.id
       and inscricao_id is null and apagado_em is null;
    if not found then
      raise exception 'comprovativo_invalido';   -- desfaz tudo
    end if;
  end if;

  -- Caixa da newsletter no formulário (só com e-mail indicado)
  if (p->>'newsletter')::boolean and i.email is not null then
    insert into public.newsletter (nome, email, origem)
    values (i.nome, i.email, 'inscricao') on conflict (email) do nothing;
  end if;

  insert into public.envios (inscricao_id, modelo, canal, estado)
  values (i.id, 'confirmacao_inscricao', i.canal,
    case when (select valor from public.definicoes where chave = i.canal || '_ligado') = 'true'::jsonb
         then 'pendente' else 'em_espera' end);

  return jsonb_build_object('estado', 'ok', 'id', i.id, 'repetido', false);
end $$;

-- Reserva envios por fazer, sem que dois processos peguem no mesmo
create function public.reservar_envios(p_canal text, p_quantos integer, p_inscricao uuid default null)
returns setof public.envios language sql volatile set search_path = '' as $$
  update public.envios e
     set estado = 'a_enviar', reservado_em = now(), tentativas = e.tentativas + 1
   where e.id in (
     select x.id from public.envios x
       join public.inscricoes i on i.id = x.inscricao_id
       join public.workshops w on w.id = i.workshop_id
      where x.canal = p_canal and x.estado = 'pendente' and x.proxima_em <= now()
        and (p_inscricao is null or x.inscricao_id = p_inscricao)
        and i.cancelada_em is null
        and (select valor from public.definicoes where chave = p_canal || '_ligado') = 'true'::jsonb
        and (x.modelo <> 'confirmacao_inscricao' or num_nulls(w.data, w.hora_inicio, w.hora_fim,
             w.edicao, w.moderacao, w.formato, w.participacao, w.hora_entrada) = 0)
      order by x.criado_em limit p_quantos
      for update of x skip locked)
  returning e.*;
$$;

-- O membro tem um destes papéis, está activo e entrou com segundo factor?
create function privado.tem_papel(variadic p_papeis text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt()->>'aal', '') = 'aal2' and exists (
    select 1 from public.membros
     where id = auth.uid() and activo and papeis && p_papeis);
$$;

-- ============================================================
-- Permissões: tirar tudo e dar só o necessário
-- ============================================================
-- Tabelas e funções criadas no futuro também nascem fechadas
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges revoke execute on functions from public;

revoke all on all tables    in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke all on function public.consumir_limite(text, integer, integer),
  public.registar_inscricao(jsonb), public.reservar_envios(text, integer, uuid)
  from public, anon, authenticated;
revoke all on function privado.tem_papel(text[]) from public, anon;

grant usage on schema public to service_role, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
revoke update, delete, truncate on public.registo_de_accoes from service_role;
grant usage on all sequences in schema public to service_role;
grant execute on function public.consumir_limite(text, integer, integer),
  public.registar_inscricao(jsonb), public.reservar_envios(text, integer, uuid) to service_role;

grant usage on schema privado to authenticated;
grant execute on function privado.tem_papel(text[]) to authenticated;
grant select on public.membros, public.workshops, public.workshop_acesso, public.inscricoes,
  public.contribuicoes, public.comprovativos, public.envios, public.newsletter,
  public.registo_de_accoes to authenticated;
-- definicoes e limites: nenhum membro acede directamente

alter table public.membros           enable row level security;
alter table public.workshops         enable row level security;
alter table public.workshop_acesso   enable row level security;
alter table public.inscricoes        enable row level security;
alter table public.contribuicoes     enable row level security;
alter table public.comprovativos     enable row level security;
alter table public.envios            enable row level security;
alter table public.newsletter        enable row level security;
alter table public.definicoes        enable row level security;
alter table public.limites           enable row level security;
alter table public.registo_de_accoes enable row level security;

create policy ler on public.membros for select to authenticated
  using (id = (select auth.uid()) or (select privado.tem_papel('administrador')));
create policy ler on public.workshops for select to authenticated
  using ((select privado.tem_papel('administrador','mensagens','financeiro')));
create policy ler on public.workshop_acesso for select to authenticated
  using ((select privado.tem_papel('administrador','mensagens')));
create policy ler on public.inscricoes for select to authenticated
  using ((select privado.tem_papel('administrador','mensagens','financeiro')));
create policy ler on public.contribuicoes for select to authenticated
  using ((select privado.tem_papel('administrador','financeiro')));
create policy ler on public.comprovativos for select to authenticated
  using ((select privado.tem_papel('administrador','financeiro')));
create policy ler on public.envios for select to authenticated
  using ((select privado.tem_papel('administrador','mensagens')));
create policy ler on public.newsletter for select to authenticated
  using ((select privado.tem_papel('administrador','mensagens')));
create policy ler on public.registo_de_accoes for select to authenticated
  using ((select privado.tem_papel('administrador')));

-- ---------- Armazenamento privado ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('comprovativos', 'comprovativos', false, 5242880,
        array['image/jpeg','image/png','image/webp','application/pdf']);

-- Só leitura, só administrador e financeiro. Ninguém mais tem política:
-- o visitante envia por um endereço temporário, para um único ficheiro.
create policy comprovativos_ler on storage.objects for select to authenticated
  using (bucket_id = 'comprovativos' and (select privado.tem_papel('administrador','financeiro')));
