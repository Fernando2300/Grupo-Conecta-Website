-- O e-mail passa do Resend para a Brevo (decisão de 2 de Janeiro de 2027).
-- Conta só dos Workshops: 300 por dia. Fica uma margem para testes e respostas manuais.
begin;
update public.definicoes set valor = '280' where chave = 'email_maximo_diario';

-- A Brevo só reconhece repetições durante 15 minutos: um envio interrompido a meio
-- já não se repete sozinho. Fica assinalado para a equipa verificar.
create or replace function public.recuperar_envios()
returns jsonb language sql volatile set search_path = '' as $$
  with r as (update public.envios set estado = 'falhou',
      erro = 'Interrompido a meio: verificar se chegou'
    where estado = 'a_enviar' and reservado_em < now() - interval '10 minutes' returning 1)
  select to_jsonb(count(*)) from r;
$$;
commit;
