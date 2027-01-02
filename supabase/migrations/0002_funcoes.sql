-- ============================================================
-- Funções de apoio às Edge Functions. Todas devolvem jsonb e só
-- service_role as pode executar (as permissões estão no fim).
-- ============================================================

-- Copia os dados públicos de data/site.json. Não toca nos que se preenchem aqui.
create function public.sincronizar_workshop(p jsonb)
returns jsonb language sql volatile set search_path = '' as $$
  insert into public.workshops as w (id, numero, tema, orador, data, hora_inicio, hora_fim,
                                     inscricoes_abertas, valor_minimo, sincronizado_em)
  values (p->>'id', (p->>'numero')::integer, p->>'tema', coalesce(p->>'orador', ''),
          nullif(p->>'data', '')::date, nullif(p->>'hora_inicio', '')::time,
          nullif(p->>'hora_fim', '')::time, (p->>'inscricoes_abertas')::boolean,
          (p->>'valor_minimo')::integer, now())
  on conflict (id) do update set numero = excluded.numero, tema = excluded.tema,
    orador = excluded.orador, data = excluded.data, hora_inicio = excluded.hora_inicio,
    hora_fim = excluded.hora_fim, inscricoes_abertas = excluded.inscricoes_abertas,
    valor_minimo = excluded.valor_minimo, sincronizado_em = now()
  returning to_jsonb(w.id);
$$;

-- Reserva o lugar de um comprovativo antes de o ficheiro ser enviado
create function public.preparar_comprovativo(p_workshop text)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare v_id uuid := gen_random_uuid();
begin
  if not exists (select 1 from public.workshops where id = p_workshop and inscricoes_abertas) then
    return jsonb_build_object('estado', 'encerradas');
  end if;
  insert into public.comprovativos (id, workshop_id, caminho)
  values (v_id, p_workshop, p_workshop || '/' || v_id);
  return jsonb_build_object('estado', 'ok', 'id', v_id, 'caminho', p_workshop || '/' || v_id);
end $$;

-- Reserva envios e junta o que é preciso para escrever a mensagem.
-- No e-mail respeita o máximo diário (o dia do Resend muda à meia-noite UTC).
create function public.proximos_envios(p_canal text, p_quantos integer, p_inscricao uuid default null)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare v_quantos integer := p_quantos; v_res jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('envios_' || p_canal));
  if p_canal = 'email' then
    select least(p_quantos, greatest(0,
        (select (valor #>> '{}')::integer from public.definicoes where chave = 'email_maximo_diario')
        - count(*)::integer)) into v_quantos
      from public.envios
     where canal = 'email' and estado in ('a_enviar','enviado','entregue','lido')
       and reservado_em >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'modelo', e.modelo, 'tentativas', e.tentativas,
      'nome', i.nome, 'telefone', i.telefone, 'email', i.email,
      'edicao', w.edicao, 'tema', w.tema, 'orador', w.orador, 'moderacao', w.moderacao,
      'data', w.data, 'hora_inicio', w.hora_inicio, 'hora_fim', w.hora_fim,
      'formato', w.formato, 'participacao', w.participacao, 'hora_entrada', w.hora_entrada)), '[]')
    into v_res
    from public.reservar_envios(p_canal, v_quantos, p_inscricao) e
    join public.inscricoes i on i.id = e.inscricao_id
    join public.workshops w on w.id = i.workshop_id;
  return v_res;
end $$;

create function public.concluir_envio(p jsonb)
returns jsonb language sql volatile set search_path = '' as $$
  update public.envios set
    estado = p->>'estado', id_externo = coalesce(p->>'id_externo', id_externo),
    erro = left(p->>'erro', 500),
    enviado_em = case when p->>'estado' = 'enviado' then now() else enviado_em end,
    proxima_em = now() + make_interval(secs => coalesce((p->>'esperar')::integer, 0))
  where id = (p->>'id')::uuid and estado = 'a_enviar'
  returning to_jsonb(estado);
$$;

-- Demasiadas confirmações para o mesmo e-mail: a inscrição fica, a mensagem espera
create function public.reter_envio(p_inscricao uuid)
returns jsonb language sql volatile set search_path = '' as $$
  with r as (update public.envios set estado = 'em_espera', erro = 'Limite de mensagens para este e-mail'
   where inscricao_id = p_inscricao and estado = 'pendente' returning 1)
  select to_jsonb(count(*)) from r;
$$;

-- Envios interrompidos a meio. O Resend reconhece a repetição durante 24 horas,
-- por isso o e-mail repete-se; no WhatsApp não há essa garantia e a equipa verifica.
create function public.recuperar_envios()
returns jsonb language sql volatile set search_path = '' as $$
  with r as (update public.envios set
      estado = case when canal = 'email' and reservado_em > now() - interval '20 hours'
                    then 'pendente' else 'falhou' end,
      erro = 'Interrompido a meio: verificar se chegou'
    where estado = 'a_enviar' and reservado_em < now() - interval '10 minutes' returning 1)
  select to_jsonb(count(*)) from r;
$$;

create function public.subscrever_newsletter(p_nome text, p_email text)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  insert into public.newsletter as n (nome, email, origem) values (p_nome, p_email, 'home')
  on conflict (email) do update
    set nome = excluded.nome, estado = 'por_confirmar', cancelada_em = null
    where n.estado = 'cancelada';
  return '"ok"';
end $$;

create function public.cancelar_newsletter(p_codigo uuid)
returns jsonb language plpgsql volatile set search_path = '' as $$
begin
  update public.newsletter set estado = 'cancelada', cancelada_em = now()
   where codigo_cancelar = p_codigo and estado <> 'cancelada';
  return '"ok"';
end $$;

-- Ficheiros sem inscrição ao fim de 48 horas
create function public.comprovativos_abandonados()
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'caminho', caminho)), '[]') from (
    select id, caminho from public.comprovativos
     where inscricao_id is null and apagado_em is null and criado_em < now() - interval '48 hours'
     order by criado_em limit 100) x;
$$;

create function public.esquecer_comprovativos(p_ids uuid[])
returns jsonb language sql volatile set search_path = '' as $$
  with a as (delete from public.comprovativos where id = any (p_ids) and inscricao_id is null returning 1),
       l as (delete from public.limites where janela < now() - interval '2 days' returning 1)
  select to_jsonb(count(*)) from a;
$$;

-- A chave das tarefas é criada e guardada no cofre do Supabase (0003); ninguém a vê.
create function public.chave_tarefas_valida(p_chave text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(exists (select 1 from vault.decrypted_secrets
    where name = 'chave_tarefas' and decrypted_secret = p_chave));
$$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname in (
              'sincronizar_workshop','preparar_comprovativo','proximos_envios','concluir_envio',
              'reter_envio','recuperar_envios','subscrever_newsletter','cancelar_newsletter',
              'comprovativos_abandonados','esquecer_comprovativos','chave_tarefas_valida')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
