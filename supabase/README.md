# Backend da inscrição (Supabase)

Esta pasta **não faz parte do site publicado** (o workflow do Pages deixa-a de fora). Não ponha aqui segredos nem dados de inscritos.

| Ficheiro | O que é |
|---|---|
| `migrations/0001_inscricao.sql` | Tabelas, permissões e armazenamento privado |
| `migrations/0002_funcoes.sql` | Funções da base de dados usadas pela Edge Function |
| `migrations/0003_tarefas.sql` | Agendamento de 5 em 5 minutos (correr depois de publicar a função) |
| `migrations/0004_telefone_partilhado.sql` | Permite várias pessoas com o mesmo telefone |
| `migrations/0005_email_brevo.sql` | Limite diário e regra de repetição da Brevo |
| `functions/inscricao/index.ts` | Edge Function única: inscrição, comprovativo, newsletter e tarefas |
| `testes/` | Testes das permissões e da função, numa base PostgreSQL local |

## Rotas (POST, JSON), a partir de `/functions/v1/inscricao`

| Rota | Corpo | Sucesso |
|---|---|---|
| `/ficheiro` | `workshop`, `tipo`, `tamanho` | `comprovativo_id`, `enviar_para` (enviar o ficheiro com `PUT`, com o `Content-Type` certo) |
| `/` | `pedido_id` (UUID criado no browser, igual em cada repetição), `workshop`, `nome`, `genero` (`feminino`, `masculino`), `telefone` (com `+` e código do país), `provincia` ou `pais`, `canal` (`whatsapp`, `email`), `email`, `valor`, `comprovativo_id`, `origem`, `newsletter`, `consentimento: true`, `consentimento_versao` | `{"estado":"ok"}` |
| `/newsletter` | `nome`, `email` | `{"estado":"ok"}` |
| `/newsletter/cancelar` | `codigo` | `{"estado":"ok"}` |

| HTTP | `estado` |
|---|---|
| 400 | `campos_invalidos` (com `campos`), `ficheiro_invalido` |
| 409 | `ja_inscrito` (mesmo número e mesmo nome), `limite_telefone` (já há 5 pessoas com este número), `encerradas`, `valor_minimo` (com `valor`), `falta_comprovativo`, `falta_valor` |
| 429 | `demasiados_pedidos` |
| 503 | `indisponivel` |

## Interruptores
Na tabela `definicoes`: `email_ligado`, `whatsapp_ligado` e `email_maximo_diario`. Ligar não envia as confirmações que ficaram «em espera».

## Segredos da função
`BREVO_API_KEY`; para o WhatsApp, `WHATSAPP_TOKEN` e `WHATSAPP_NUMERO_ID`. Põem-se directamente no Supabase. A opção «Verify JWT» da função fica desligada.
