import subprocess, json, sys, threading
def q(sql, role=None, claims=None):
    pre=''
    if claims: pre+="set request.jwt.claims='%s';"%json.dumps(claims)
    if role: pre+=f'set role {role};'
    r=subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1','-d','t3','-c',pre+sql],capture_output=True,text=True)
    return (r.stdout.strip() if r.returncode==0 else 'ERRO '+r.stderr.strip())
res=[]
def ok(n,c,d=''):
    res.append(c); print('OK  ' if c else 'FALHA',n,'' if c else d)
U=lambda n:f'00000000-0000-0000-0000-{n:012d}'
q("insert into public.workshops(id,numero,tema,inscricoes_abertas) values('ws9',9,'TESTE',true),('ws8',8,'TESTE',false);insert into public.workshops(id,numero,tema,inscricoes_abertas,valor_minimo) values('ws10',10,'PAGO',true,500)")
def reg(**k):
    d=dict(pedido_id=U(1),workshop_id='ws9',nome='TESTE Um',genero='feminino',telefone='+244900000001',provincia='Huambo',canal='whatsapp',consentimento_versao='2027-01');d.update(k)
    d={a:b for a,b in d.items() if b is not None}
    o=q("select public.registar_inscricao('%s')"%json.dumps(d),'service_role')
    try: return json.loads(o)
    except Exception: return {'estado':o}
q(f"insert into public.comprovativos(id,workshop_id,caminho) values('{U(900)}','ws9','ws9/a.jpg'),('{U(901)}','ws9','ws9/b.jpg'); insert into storage.objects(bucket_id,name) values('comprovativos','ws9/a.jpg')")
# inscrição
ok('inscrição com comprovativo',reg(valor=500,comprovativo_id=U(900),comprovativo_tipo='image/jpeg',comprovativo_tamanho=1000)['estado']=='ok')
ok('repetir o mesmo pedido não duplica',reg().get('repetido') is True)
ok('mesmo número no mesmo workshop é recusado',reg(pedido_id=U(2))['estado']=='ja_inscrito')
ok('comprovativo de outra pessoa não se reutiliza','comprovativo_invalido' in reg(pedido_id=U(3),telefone='+244900000003',valor=500,comprovativo_id=U(900))['estado'])
ok('falha desfaz a inscrição toda',q("select count(*) from public.inscricoes where telefone='+244900000003'")=='0')
ok('inscrições encerradas',reg(pedido_id=U(4),workshop_id='ws8')['estado']=='encerradas')
ok('workshop pago exige o valor mínimo',reg(pedido_id=U(5),workshop_id='ws10',valor=200)['estado']=='valor_minimo')
ok('workshop pago exige comprovativo',reg(pedido_id=U(5),workshop_id='ws10',valor=500)['estado']=='falta_comprovativo')
ok('contribuição sem comprovativo fica por comprovar',reg(pedido_id=U(6),telefone='+244900000006',valor=200)['estado']=='ok' and q("select estado from public.contribuicoes c join public.inscricoes i on i.id=c.inscricao_id where telefone='+244900000006'")=='por_comprovar')
ok('fora de Angola',reg(pedido_id=U(7),telefone='+351900000007',provincia=None,pais='Portugal')['estado']=='ok')
ok('Angola sem província é recusada','ERRO' in reg(pedido_id=U(8),telefone='+244900000008',provincia=None)['estado'])
ok('canal e-mail sem e-mail é recusado','ERRO' in reg(pedido_id=U(8),telefone='+244900000008',canal='email')['estado'])
out=[]
ts=[threading.Thread(target=lambda n=n:out.append(reg(pedido_id=U(100+n),telefone='+244900000100')['estado'])) for n in range(8)]
[t.start() for t in ts];[t.join() for t in ts]
ok('8 pedidos simultâneos, uma só inscrição',sorted(out)==['ja_inscrito']*7+['ok'],str(out))
q("update public.inscricoes set cancelada_em=now() where telefone='+351900000007'")
ok('inscrição cancelada permite nova inscrição',reg(pedido_id=U(20),telefone='+351900000007',provincia=None,pais='Portugal')['estado']=='ok')
q("delete from public.inscricoes where pedido_id='%s'"%U(20))
ok('número de Angola mal escrito é recusado','ERRO' in reg(pedido_id=U(21),telefone='+2440900000001')['estado'])
ok('newsletter pela inscrição',reg(pedido_id=U(22),telefone='+244900000022',canal='email',email='n@example.com',newsletter=True)['estado']=='ok' and q("select estado||origem from public.newsletter where email='n@example.com'")=='por_confirmarinscricao')
q("delete from public.inscricoes where pedido_id='%s'"%U(22))
# envios
ok('WhatsApp desligado: tudo em espera',q("select distinct estado from public.envios")=='em_espera')
ok('WhatsApp desligado: nada a reservar',q("update public.envios set estado='pendente';")=='' and q("select count(*) from public.reservar_envios('whatsapp',10)",'service_role')=='0')
q("update public.definicoes set valor='true' where chave='whatsapp_ligado'")
ok('dados do workshop incompletos: não envia',q("select count(*) from public.reservar_envios('whatsapp',10)",'service_role')=='0')
q("update public.workshops set data='2027-01-10',hora_inicio='16:00',hora_fim='17:50',edicao='x',moderacao='x',formato='x',participacao='x',hora_entrada='15:30'")
n=q("select count(*) from public.reservar_envios('whatsapp',10)",'service_role')
ok('completo e ligado: reserva cada um uma vez, sem os cancelados',n=='3' and q("select count(*) from public.reservar_envios('whatsapp',10)",'service_role')=='0',n)
ok('a mesma mensagem não se cria duas vezes','envio_unico' in q("insert into public.envios(inscricao_id,modelo,canal) select inscricao_id,modelo,canal from public.envios limit 1"))
ok('limite de pedidos',[q("select public.consumir_limite('x',2,3600)",'service_role') for _ in range(3)]==['t','t','f'])
# permissões
q("insert into public.workshop_acesso values('ws9','l','i','s','g');insert into public.newsletter(nome,email,origem) values('TESTE','teste@example.com','home');insert into public.registo_de_accoes(accao) values('x')")
C=lambda t:q(f"select attname from pg_attribute where attrelid='public.{t}'::regclass and attnum=1")
tabs=q("select tablename from pg_tables where schemaname='public' order by 1").split('\n')
ok('RLS ligado em todas as tabelas',q("select count(*) from pg_class c join pg_namespace n on n.oid=relnamespace where nspname='public' and relkind='r' and not relrowsecurity")=='0')
for t in tabs:
    bad=[a for a,s in dict(ler=f'select * from public.{t}',inserir=f'insert into public.{t} default values',alterar=f'update public.{t} set {C(t)}=default',apagar=f'delete from public.{t}').items() if 'permission denied' not in q(s,'anon')]
    ok(f'visitante: {t} totalmente fechada ({q("select count(*) from public."+t)} linhas lá dentro)',not bad,str(bad))
for f in ["public.consumir_limite('x',1,1)","public.registar_inscricao('{}')","public.reservar_envios('email',1)","privado.tem_papel('administrador')"]:
    ok('visitante: não executa '+f.split('(')[0],'permission denied' in q('select '+f,'anon'))
ok('visitante: não vê ficheiros',q('select count(*) from storage.objects','anon')=='0')
ok('visitante: não envia ficheiros sem endereço temporário','row-level security' in q("insert into storage.objects(bucket_id,name) values('comprovativos','z')",'anon'))
q("delete from storage.objects",'anon'); ok('visitante: não apaga ficheiros',q('select count(*) from storage.objects')=='1')
ok('armazenamento é privado',q("select public from storage.buckets")=='f')
papeis={11:'administrador',12:'mensagens',13:'financeiro'}
q(''.join(f"insert into auth.users values('{U(n)}');insert into public.membros values('{U(n)}','TESTE','{{{p}}}');" for n,p in papeis.items())+f"insert into auth.users values('{U(14)}'),('{U(15)}');insert into public.membros values('{U(15)}','TESTE','{{administrador}}',false)")
def ve(n,aal='aal2'):
    c=dict(sub=U(n),aal=aal); s=[]
    for t in tabs+['storage.objects']:
        r=q(f'select count(*) from {t if "." in t else "public."+t}','authenticated',c)
        if r.isdigit() and int(r)>0: s.append(t.replace('storage.objects','FICHEIROS'))
    return set(s)
todos=set(tabs)-{'definicoes','limites'}|{'FICHEIROS'}
ok('administrador lê tudo menos uso interno',ve(11)==todos,str(ve(11)^todos))
ok('mensagens: sem valores nem comprovativos',ve(12)=={'membros','workshops','workshop_acesso','inscricoes','envios','newsletter'},str(ve(12)))
ok('financeiro: sem dados da reunião nem envios',ve(13)=={'membros','workshops','inscricoes','contribuicoes','comprovativos','FICHEIROS'},str(ve(13)))
ok('sem segundo factor: só o próprio registo',ve(11,'aal1')=={'membros'},str(ve(11,'aal1')))
ok('conta que não é da equipa: nada',ve(14)==set(),str(ve(14)))
ok('membro desactivado: só o próprio registo',ve(15)=={'membros'},str(ve(15)))
ok('membro não escreve directamente','permission denied' in q("update public.contribuicoes set valor_confirmado=1",'authenticated',dict(sub=U(11),aal='aal2')))
q("create table public.futura(a int);insert into public.futura values(1);create function public.futura_f() returns int language sql as 'select 1'")
ok('tabela futura nasce fechada ao visitante e aos membros',all('permission denied' in q('select * from public.futura',x) for x in ('anon','authenticated')))
ok('função futura nasce fechada ao visitante','permission denied' in q('select public.futura_f()','anon'))
q(f"update public.contribuicoes set estado='confirmada',valor_confirmado=1,confirmado_em=now(),confirmado_por='{U(13)}'")
ok('não se apaga um membro com histórico','foreign key' in q(f"delete from auth.users where id='{U(13)}'"))
ok('registo de acções não se altera nem apaga','permission denied' in q("delete from public.registo_de_accoes",'service_role'))
print(f'\n{sum(res)} de {len(res)} passaram'); sys.exit(not all(res))
