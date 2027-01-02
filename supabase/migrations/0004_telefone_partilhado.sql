-- Decisão de 2 de Janeiro de 2027: pessoas diferentes podem partilhar o telefone.
-- Recusa-se só o mesmo número com o mesmo nome (sem contar maiúsculas, acentos,
-- espaços e pontuação), até 5 pessoas por número em cada workshop.
begin;

alter table public.inscricoes add column nome_chave text not null generated always as (
  regexp_replace(lower(normalize(nome, NFD)), '[\u0300-\u036F[:space:][:punct:]]', '', 'g')) stored;

drop index public.inscricao_unica;
create unique index inscricao_unica on public.inscricoes (workshop_id, telefone, nome_chave)
  where cancelada_em is null;

create or replace function public.registar_inscricao(p jsonb)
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

  -- Um pedido de cada vez por número, para a contagem ser certa
  perform pg_advisory_xact_lock(hashtext(w.id || (p->>'telefone')));
  if (select count(*) >= 5 and not bool_or(pedido_id = (p->>'pedido_id')::uuid)
        from public.inscricoes
       where workshop_id = w.id and telefone = p->>'telefone' and cancelada_em is null) then
    return jsonb_build_object('estado', 'limite_telefone');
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

commit;
select 'PASSO 7 CONCLUÍDO' as resultado, count(*) as inscricoes from public.inscricoes;
