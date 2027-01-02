// Corre a função real contra uma base PostgreSQL real; Storage, Brevo, Meta e site.json simulados.
import pg from "pg";
const db = new pg.Pool({ host: process.env.PGHOST, database: "t3", user: "postgres" });
const q = async (s, a) => (await db.query(s, a)).rows;
const um = async (s, a) => Object.values((await q(s, a))[0] ?? {})[0];
let n = 0, f = 0;
const ok = (nome, c, d) => { n++; if (!c) f++; console.log(c ? "OK   " : "FALHA", nome, c ? "" : JSON.stringify(d)); };
const J = (x, s = 200) => new Response(JSON.stringify(x), { status: s });

const ambiente = { SUPABASE_URL: "http://sb", SUPABASE_SECRET_KEYS: '{"default":"sb_secret_teste"}' };
const site = { workshopActivo: "ws9", pagamento: { valorMinimo: 500 }, workshops: [
  { id: "ws8", numero: 8, tema: "Antigo", inscricoes: "encerradas", valorMinimo: 0 },
  { id: "ws9", numero: 9, tema: "Tema <TESTE> & mais", orador: "Orador Teste", data: "2099-01-10", horaInicio: "16:00", horaFim: "17:50", inscricoes: "abertas", valorMinimo: 0 }] };
let siteEmBaixo = false, brevo = () => J({ messageId: "<" + Math.random() + ">" }, 201), meta = () => J({ messages: [{ id: "wamid." + Math.random() }] });
const ficheiros = new Map(), pedidos = [], adiados = [];
const FN = { consumir_limite: 1 };
globalThis.Deno = { env: { get: (k) => ambiente[k] }, serve: () => {} };
globalThis.EdgeRuntime = { waitUntil: (p) => adiados.push(p) };
globalThis.fetch = async (url, o = {}) => {
  const u = new URL(url), h = new Headers(o.headers);
  if (u.pathname.endsWith("/data/site.json")) return siteEmBaixo ? J({}, 500) : J(site);
  if (u.host === "sb") {
    if (h.get("apikey") !== "sb_secret_teste") return J({}, 401);
    if (u.pathname.startsWith("/rest/v1/rpc/")) {
      const a = JSON.parse(o.body), ks = Object.keys(a), c = await db.connect();
      try {
        await c.query("begin; set local role service_role");
        const r = await c.query(`select to_jsonb(public.${u.pathname.split("/").pop()}(${ks.map((k, i) => `${k} => $${i + 1}`)})) r`,
          ks.map((k) => k === "p" ? JSON.stringify(a[k]) : a[k]));
        await c.query("commit"); return J(r.rows[0].r);
      } catch (e) { await c.query("rollback"); return J({ message: e.message }, 400); } finally { c.release(); }
    }
    const p = u.pathname.replace("/storage/v1/", "");
    if (p.startsWith("object/upload/sign/")) return J({ url: "/" + p + "?token=t" });
    if (o.method === "DELETE") { const l = JSON.parse(o.body).prefixes; l.forEach((x) => ficheiros.delete(x)); return J([]); }
    const b = ficheiros.get(p.replace("object/comprovativos/", "")); return b ? new Response(b) : J({}, 400);
  }
  pedidos.push({ host: u.host, h, corpo: JSON.parse(o.body) });
  return u.host === "api.brevo.com" ? brevo() : meta();
};
console.error = () => {};
const { tratar } = await import("../functions/inscricao/index.ts");
let ip = 0;
const pedir = async (rota, corpo, h = {}) => {
  const r = await tratar(new Request("http://x/functions/v1/inscricao" + rota, { method: "POST", body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    headers: { origin: "https://workshops.gconecta.com", "x-forwarded-for": `10.0.${ip >> 8}.${ip++ & 255}`, ...h } }));
  const c = await r.json(); await Promise.all(adiados.splice(0)); return { s: r.status, c, h: r.headers };
};
let t = 900000000;
const base = (x = {}) => ({ pedido_id: crypto.randomUUID(), workshop: "ws9", nome: "  TESTE   Um ", genero: "feminino", telefone: "+244 " + ++t, provincia: "Huambo", canal: "whatsapp", consentimento: true, consentimento_versao: "2027-01", ...x });
const estadoDe = (id) => um("select e.estado from public.envios e join public.inscricoes i on i.id=inscricao_id where pedido_id=$1", [id]);

let r = await pedir("", base());
ok("inscrição simples", r.s === 200 && r.c.estado === "ok", r);
ok("site.json sincronizado", (await um("select tema from public.workshops where id='ws9'")) === "Tema <TESTE> & mais");
ok("nome e telefone normalizados", (await um("select nome||telefone from public.inscricoes")) === "TESTE Um+244" + t);
ok("a resposta não traz dados da inscrição", Object.keys(r.c).join() === "estado", r.c);
ok("CORS só para o site", r.h.get("access-control-allow-origin") === "https://workshops.gconecta.com" && (await pedir("", base(), { origin: "https://mau.example" })).s === 403);
let b = base(); await pedir("", b); r = await pedir("", b);
ok("repetir o mesmo pedido dá sucesso e não duplica", r.s === 200 && +(await um("select count(*) from public.inscricoes where pedido_id=$1", [b.pedido_id])) === 1);
r = await pedir("", { ...b, pedido_id: crypto.randomUUID() }); ok("número repetido", r.s === 409 && r.c.estado === "ja_inscrito", r);
r = await pedir("", { ...b, pedido_id: crypto.randomUUID(), nome: "teste um" }); ok("mesmo nome sem maiúsculas é repetido", r.c.estado === "ja_inscrito", r);
const fam = { ...base(), nome: "João da Silva" }; await pedir("", fam);
r = await pedir("", { ...fam, pedido_id: crypto.randomUUID(), nome: "JOAO  da-silva" }); ok("acentos, espaços e hífen não contam", r.c.estado === "ja_inscrito", r);
r = await pedir("", { ...fam, pedido_id: crypto.randomUUID(), nome: "Maria da Silva" }); ok("telefone partilhado: outra pessoa inscreve-se", r.s === 200, r);
const muitos = await Promise.all([..."ABCDEF"].map((z) => pedir("", { ...fam, pedido_id: crypto.randomUUID(), nome: "Pessoa " + z })));
ok("até 5 pessoas por número, mesmo com pedidos ao mesmo tempo", muitos.filter((z) => z.s === 200).length === 3 && muitos.filter((z) => z.c.estado === "limite_telefone").length === 3, muitos.map((z) => z.c.estado));
ok("nomes noutros alfabetos não se confundem", (await um("select count(distinct regexp_replace(lower(normalize(x, NFD)), '[\\u0300-\\u036F[:space:][:punct:]]', '', 'g')) from unnest(array['Иван','Анна']) x")) == 2);
for (const [campo, x] of Object.entries({ nome: { nome: "<b>x</b>" }, genero: { genero: "x" }, telefone: { telefone: "+2440900000" }, provincia: { provincia: "Lisboa" }, canal: { canal: "sms" }, email: { canal: "email" }, valor: { valor: 2.5 }, consentimento: { consentimento: false }, workshop: { workshop: "ws9'--" } })) {
  r = await pedir("", base(x)); ok("recusa " + campo + " inválido", r.s === 400 && r.c.campos.join() === campo, r.c);
}
ok("JSON inválido, lista e corpo grande", (await pedir("", "{")).s === 400 && (await pedir("", "[]")).s === 400 && (await pedir("", '"' + "a".repeat(11000) + '"')).s === 413);
ok("workshop encerrado", (await pedir("", base({ workshop: "ws8" }))).c.estado === "encerradas");
ok("fora de Angola", (await pedir("", base({ telefone: "+351912345678", provincia: "", pais: "Portugal" }))).s === 200);
// comprovativo
const PDF = new TextEncoder().encode("%PDF-1.7 teste");
const sobe = async (bytes) => { const x = (await pedir("/ficheiro", { workshop: "ws9", tipo: "application/pdf", tamanho: 100 })).c; if (bytes) ficheiros.set("ws9/" + x.comprovativo_id, bytes); return x; };
let x = await sobe(PDF);
ok("endereço temporário para um só ficheiro", x.enviar_para === `http://sb/storage/v1/object/upload/sign/comprovativos/ws9/${x.comprovativo_id}?token=t`, x);
r = await pedir("", base({ valor: 500, comprovativo_id: x.comprovativo_id }));
ok("inscrição com comprovativo", r.s === 200 && (await um("select tipo from public.comprovativos where id=$1", [x.comprovativo_id])) === "application/pdf", r);
ok("comprovativo já usado é recusado", (await pedir("", base({ valor: 500, comprovativo_id: x.comprovativo_id }))).c.estado === "ficheiro_invalido");
ok("ficheiro que não chegou", (await pedir("", base({ valor: 500, comprovativo_id: (await sobe()).comprovativo_id }))).c.estado === "ficheiro_invalido");
ok("programa disfarçado de PDF", (await pedir("", base({ valor: 500, comprovativo_id: (await sobe(new TextEncoder().encode("MZ....<script>"))).comprovativo_id }))).c.estado === "ficheiro_invalido");
ok("tipo ou tamanho errado", (await pedir("/ficheiro", { workshop: "ws9", tipo: "text/html", tamanho: 6e6 })).c.campos.join() === "tipo,tamanho");
// mensagens
const externos = (h) => pedidos.filter((p) => p.host === h);
b = base({ canal: "email", email: "Teste@Example.com" }); await pedir("", b);
ok("desligado: nada sai, fica em espera", pedidos.length === 0 && (await estadoDe(b.pedido_id)) === "em_espera");
await q("update public.definicoes set valor='true' where chave='email_ligado'"); ambiente.BREVO_API_KEY = "x";
b = base({ canal: "email", email: "a@example.com" }); await pedir("", b);
ok("faltam dados do workshop: grava e espera", pedidos.length === 0 && (await estadoDe(b.pedido_id)) === "pendente");
await q("update public.workshops set edicao='4.ª Edição',moderacao='Moderação Teste',formato='Online (Zoom)',participacao='Gratuita',hora_entrada='15:30' where id='ws9'");
const corre = (k) => pedir("/tarefas", {}, k ? { "x-chave-tarefas": k } : {});
ok("tarefas recusam visitante", (await corre()).s === 401 && (await corre("errada")).s === 401 && pedidos.length === 0);
r = await corre("chave-de-teste"); ok("dados completos: a tarefa envia o que esperava", r.c.emails === 1 && (await estadoDe(b.pedido_id)) === "enviado", r);
let m = externos("api.brevo.com")[0];
ok("e-mail certo e sem HTML injectado", m.corpo.to[0].email === "a@example.com" && m.corpo.sender.email === "workshops@gconecta.com" && m.corpo.htmlContent.includes("Tema &#60;TESTE&#62; &#38; mais") && m.corpo.textContent.includes("10 de Janeiro de 2099") && m.corpo.textContent.includes("16h00 - 17h50") && !/undefined|null/.test(m.corpo.htmlContent + m.corpo.textContent + m.corpo.subject));
ok("chave que impede repetição na Brevo", /^[0-9a-f-]{36}$/.test(m.corpo.headers.idempotencyKey));
await corre("chave-de-teste"); ok("correr outra vez não reenvia", externos("api.brevo.com").length === 1);
brevo = () => J({ name: "internal" }, 500); b = base({ canal: "email", email: "b@example.com" }); r = await pedir("", b);
ok("Brevo em baixo: inscrição gravada, envio repete-se", r.s === 200 && (await estadoDe(b.pedido_id)) === "pendente");
brevo = () => J({ name: "" , code: "not_enough_credits" }, 400); await q("update public.envios set proxima_em=now() where estado='pendente'"); await corre("chave-de-teste");
ok("limite do dia: volta a tentar 3 horas depois", await um("select bool_and(proxima_em > now() + interval '170 minutes') from public.envios where estado='pendente'"));
brevo = () => J({ code: "invalid_parameter" }, 400); b = base({ canal: "email", email: "c@example.com" }); await pedir("", b);
ok("erro definitivo: falhou", (await estadoDe(b.pedido_id)) === "falhou");
brevo = () => J({ messageId: "<" + Math.random() + ">" }, 201);
const bs = []; for (let i = 0; i < 4; i++) { bs.push(base({ canal: "email", email: "mesmo@example.com" })); r = await pedir("", bs[i]); }
ok("4.ª confirmação para o mesmo e-mail fica retida, inscrição gravada", r.s === 200 && (await estadoDe(bs[2].pedido_id)) === "enviado" && (await estadoDe(bs[3].pedido_id)) === "em_espera");
await q("update public.definicoes set valor='1' where chave='email_maximo_diario'"); b = base({ canal: "email", email: "d@example.com" }); await pedir("", b);
ok("máximo diário respeitado", (await estadoDe(b.pedido_id)) === "pendente"); await q("update public.definicoes set valor='80' where chave='email_maximo_diario'");
await q("update public.envios set estado='a_enviar', reservado_em=now()-interval '15 minutes' where inscricao_id=(select id from public.inscricoes where pedido_id=$1)", [b.pedido_id]); await corre("chave-de-teste");
ok("envio interrompido: assinalado, não se repete sozinho", (await estadoDe(b.pedido_id)) === "falhou");
brevo = () => { throw new TypeError("rede"); }; b = base({ canal: "email", email: "e@example.com" }); await pedir("", b); const e1 = await estadoDe(b.pedido_id);
await q("update public.envios set proxima_em=now() where erro='Sem resposta da Brevo'"); await corre("chave-de-teste");
ok("Brevo sem resposta: repete uma vez e depois assinala", e1 === "pendente" && (await estadoDe(b.pedido_id)) === "falhou", e1); brevo = () => J({ messageId: "x" + Math.random() }, 201);
brevo = () => { throw new TypeError("rede"); }; b = base({ canal: "email", email: "f@example.com" }); await pedir("", b);
brevo = () => J({ code: "duplicate_parameter" }, 400); await q("update public.envios set proxima_em=now() where erro='Sem resposta da Brevo'"); await corre("chave-de-teste");
ok("repetição já recebida pela Brevo conta como enviada", (await estadoDe(b.pedido_id)) === "enviado"); brevo = () => J({ messageId: "y" + Math.random() }, 201);
ok("WhatsApp nunca contactado até aqui", externos("graph.facebook.com").length === 0);
await q("update public.definicoes set valor='true' where chave='whatsapp_ligado'"); Object.assign(ambiente, { WHATSAPP_TOKEN: "x", WHATSAPP_NUMERO_ID: "1" });
await corre("chave-de-teste"); ok("ligar não dispara as confirmações antigas", externos("graph.facebook.com").length === 0);
b = base(); await pedir("", b); m = externos("graph.facebook.com")[0]?.corpo;
ok("WhatsApp: as 10 variáveis do modelo v2", m?.template.components[0].parameters.map((p) => p.parameter_name).join() === "nome,edicao,tema,orador,moderacao,data,horario,formato,participacao,hora_entrada" && (await estadoDe(b.pedido_id)) === "enviado", m);
meta = () => { throw new TypeError("rede"); }; b = base(); await pedir("", b); ok("Meta sem resposta: não repete sozinho", (await estadoDe(b.pedido_id)) === "falhou");
// newsletter
r = await pedir("/newsletter", { nome: "TESTE", email: "N@example.com" }); const r2 = await pedir("/newsletter", { nome: "TESTE", email: "n@example.com" });
ok("newsletter: repetido recebe a mesma resposta", r.s === 200 && JSON.stringify(r.c) === JSON.stringify(r2.c) && +(await um("select count(*) from public.newsletter")) === 1);
await pedir("/newsletter/cancelar", { codigo: await um("select codigo_cancelar from public.newsletter") }); ok("newsletter: cancelar", (await um("select estado from public.newsletter")) === "cancelada");
await pedir("/newsletter", { nome: "TESTE", email: "n@example.com" }); ok("newsletter: voltar a subscrever", (await um("select estado from public.newsletter")) === "por_confirmar");
// limpeza, limites, falhas
await q("update public.comprovativos set criado_em=now()-interval '3 days'"); const antes = ficheiros.size; r = await corre("chave-de-teste");
ok("apaga só ficheiros abandonados", ficheiros.size === 1 && antes === 2 && ficheiros.has("ws9/" + x.comprovativo_id), [antes, ficheiros.size]);
const rs = []; for (let i = 0; i < 11; i++) rs.push((await pedir("/newsletter", { nome: "TESTE", email: `l${i}@example.com` }, { "x-forwarded-for": "9.9.9.9" })).s);
ok("limite por ligação: 10 passam, o 11.º não", rs.join() === [...Array(10).fill(200), 429].join(), rs);
ok("o IP não fica guardado", +(await um("select count(*) from public.limites where chave like '%9.9.9%'")) === 0);
// vários workshops abertos ao mesmo tempo
const dia = (k) => new Date(Date.now() + k * 864e5).toISOString().slice(0, 10);
site.workshops.push({ ...site.workshops[1], id: "ws10", numero: 10, tema: "Outro tema", data: dia(7), valorMinimo: 500 }, { ...site.workshops[1], id: "ws7", numero: 7, data: dia(-5) });
site.workshops[1].data = dia(2);
b = base(); const s9 = (await pedir("", b)).s;
r = await pedir("", { ...b, pedido_id: crypto.randomUUID(), workshop: "ws10" });
ok("dois abertos: cada um com as suas regras (ws10 é pago)", s9 === 200 && r.c.estado === "valor_minimo", r.c);
site.workshops[2].valorMinimo = 0; await q("update public.workshops set valor_minimo=0 where id='ws10'");
r = await pedir("", { ...b, pedido_id: crypto.randomUUID(), workshop: "ws10" });
ok("a mesma pessoa inscreve-se nos dois", r.s === 200 && +(await um("select count(distinct workshop_id) from public.inscricoes where telefone=$1", [b.telefone.replace(/ /g, "")])) === 2);
const y = (await pedir("/ficheiro", { workshop: "ws10", tipo: "image/png", tamanho: 1 })).c; ficheiros.set("ws9/" + y.comprovativo_id, PDF);
ok("comprovativo de um workshop não serve noutro", (await pedir("", base({ valor: 500, comprovativo_id: y.comprovativo_id }))).c.estado === "ficheiro_invalido"); ficheiros.delete("ws9/" + y.comprovativo_id);
ok("workshop que já passou está fechado, mesmo esquecido aberto", (await pedir("", base({ workshop: "ws7" }))).c.estado === "encerradas");
const real = Date.now; Date.now = () => real() + 120000; siteEmBaixo = true;
ok("site.json em baixo: usa a última cópia", (await pedir("", base())).s === 200);
siteEmBaixo = false; site.workshops[1].inscricoes = "encerradas"; Date.now = () => real() + 240000;
ok("fechar no painel fecha a inscrição", (await pedir("", base())).c.estado === "encerradas" && (await pedir("/ficheiro", { workshop: "ws9", tipo: "image/png", tamanho: 1 })).s === 409);
Date.now = real;
const fns = (await q("select p.oid::regprocedure::text f from pg_proc p where pronamespace='public'::regnamespace and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))")).map((z) => z.f);
ok("visitante e membros não executam nenhuma função da base", fns.length === 0, fns);
console.log(`\n${n - f} de ${n} passaram`); await db.end(); process.exit(f ? 1 : 0);
