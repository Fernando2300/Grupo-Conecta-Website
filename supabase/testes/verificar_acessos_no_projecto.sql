-- Tenta ler, alterar e apagar como VISITANTE (anon) e como conta que não é da equipa.
-- Só verifica: se alguma tentativa passasse, era desfeita no momento. Mostra uma tabela com os resultados.
begin;
create temp table r (n serial, teste text, resultado text) on commit preserve rows;
grant all on r to anon, authenticated; grant usage on sequence r_n_seq to anon, authenticated;
do $$
declare t text; op text; papel text; abertas text; c bigint; total int := 0;
begin
  foreach papel in array array['anon', 'authenticated'] loop
    abertas := '';
    for t in select tablename from pg_tables where schemaname = 'public' order by 1 loop
      foreach op in array array['select count(*) from public.%I', 'delete from public.%I', 'insert into public.%I default values'] loop
        total := total + 1;
        begin
          execute format('set local role %I', papel);
          c := 0;
          if op like 'select%' then execute format(op, t) into c;
          else execute format(op, t); get diagnostics c = row_count; end if;
          if c > 0 or op not like 'select%' then raise exception using errcode = 'P0099';  -- teve acesso: desfaz o que fez
          end if;
        exception
          when insufficient_privilege then null;
          when others then abertas := abertas || ' ' || t;
        end;
        reset role;
      end loop;
    end loop;
    insert into r (teste, resultado) values
      (papel || ': ler, inserir e apagar nas 11 tabelas', case when abertas = '' then 'RECUSADO (certo)' else 'FALHA:' || abertas end);
    execute format('set local role %I', papel);
    select count(*) into c from storage.objects where bucket_id = 'comprovativos';
    reset role;
    insert into r (teste, resultado) values (papel || ': ver comprovativos', case when c = 0 then 'NENHUM (certo)' else 'FALHA: ' || c end);
    select count(*) into c from pg_proc p where pronamespace = 'public'::regnamespace
      and has_function_privilege(papel, p.oid, 'execute');
    insert into r (teste, resultado) values (papel || ': executar funções', case when c = 0 then 'NENHUMA (certo)' else 'FALHA: ' || c end);
  end loop;
end $$;
insert into r (teste, resultado)
  select 'Existem mesmo dados para ler', (select count(*) from public.inscricoes) || ' inscrições, '
    || (select count(*) from storage.objects where bucket_id = 'comprovativos') || ' ficheiros';
insert into r (teste, resultado) select 'Comprovativos ligados a uma inscrição', count(*)::text from public.comprovativos where inscricao_id is not null;
insert into r (teste, resultado) select 'Mensagens: canal e estado', string_agg(canal || ' ' || estado, ', ') from public.envios;
insert into r (teste, resultado) select 'Origens', string_agg(origem, ', ') from public.inscricoes;
commit;
select teste, resultado from r order by n;
