-- De 5 em 5 minutos: envios por repetir, envios interrompidos e ficheiros abandonados.
-- Antes de correr: guardar o endereço do projecto no cofre (não é segredo):
--   select vault.create_secret('https://REFERENCIA.supabase.co', 'endereco_projecto');
create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'chave_tarefas')
 where not exists (select 1 from vault.decrypted_secrets where name = 'chave_tarefas');

select cron.schedule('tarefas-inscricao', '*/5 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'endereco_projecto')
           || '/functions/v1/inscricao/tarefas',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-chave-tarefas',
           (select decrypted_secret from vault.decrypted_secrets where name = 'chave_tarefas')),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
$$);
