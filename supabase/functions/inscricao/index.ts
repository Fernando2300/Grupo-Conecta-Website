/* ============================================================
   Edge Function «inscricao» — Workshops Conecta
   Ficheiro único, sem dependências, para colar no editor do Supabase.
   «Verify JWT» DESLIGADO: o visitante não tem conta. Quem protege os
   dados é este código e as permissões da base (o visitante tem zero).

   Rotas (POST, JSON), a partir de /functions/v1/inscricao
     /                     grava a inscrição
     /ficheiro             pede um endereço temporário para o comprovativo
     /newsletter           { nome, email }
     /newsletter/cancelar  { codigo }
     /tarefas              só o agendamento (cabeçalho x-chave-tarefas)
   GET /                   teste de vida

   Segredos: BREVO_API_KEY; mais tarde WHATSAPP_TOKEN e WHATSAPP_NUMERO_ID.
   Opcionais: ORIGENS, SITE_DADOS, WHATSAPP_VERSAO.
   Os interruptores do e-mail e do WhatsApp estão na tabela «definicoes».
   ============================================================ */

const env = (n: string, omissao = ""): string =>
  (globalThis as any).Deno.env.get(n) || omissao;

const BUCKET = "comprovativos";
const MAX_FICHEIRO = 5 * 1024 * 1024;
const MAX_CORPO = 10_000;
const REMETENTE = { name: "Workshops Conecta", email: "workshops@gconecta.com" };
const CONTACTO = "+244 935 269 451";
const SITE = "https://workshops.gconecta.com";
const TIPOS = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const RE_UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const RE_EMAIL = /^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$/;
const PROVINCIAS = [
  "Bengo", "Benguela", "Bié", "Cabinda", "Cuando", "Cuanza Norte", "Cuanza Sul",
  "Cubango", "Cunene", "Huambo", "Huíla", "Icolo e Bengo", "Luanda", "Lunda Norte",
  "Lunda Sul", "Malanje", "Moxico", "Moxico Leste", "Namibe", "Uíge", "Zaire",
];
// [pedidos, segundos]: por ligação à internet e no total
const LIMITES: Record<string, { ligacao: number; total: number }> = {
  inscricao: { ligacao: 30, total: 400 },
  ficheiro: { ligacao: 40, total: 120 },
  newsletter: { ligacao: 10, total: 200 },
};

class Erro extends Error {
  estado: number;
  corpo: Record<string, unknown>;
  constructor(estado: number, corpo: Record<string, unknown>) {
    super(String(corpo.estado));
    this.estado = estado;
    this.corpo = corpo;
  }
}

/* ---------- Supabase ---------- */
function chaveServico(): string {
  const novas = env("SUPABASE_SECRET_KEYS");
  return (novas && JSON.parse(novas).default) || env("SUPABASE_SERVICE_ROLE_KEY");
}

function cabecalhos(): Record<string, string> {
  const k = chaveServico();
  // As chaves novas (sb_secret_) vão só em «apikey»; as antigas são JWT
  return k.startsWith("sb_") ? { apikey: k } : { apikey: k, Authorization: "Bearer " + k };
}

async function rpc(nome: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/${nome}`, {
    method: "POST",
    headers: { ...cabecalhos(), "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(15_000),
  });
  const t = await r.text();
  if (!r.ok) {
    if (t.includes("comprovativo_invalido")) throw new Erro(400, { estado: "ficheiro_invalido" });
    console.error("rpc", nome, r.status, t.slice(0, 200).replace(/\+?\d{6,}/g, "#"));
    throw new Erro(503, { estado: "indisponivel" });
  }
  return t ? JSON.parse(t) : null;
}

const armazem = (caminho: string, init: RequestInit = {}) =>
  fetch(`${env("SUPABASE_URL")}/storage/v1/${caminho}`, {
    ...init,
    headers: { ...cabecalhos(), ...(init.headers as Record<string, string>) },
    signal: AbortSignal.timeout(20_000),
  });

/* ---------- Abusos ---------- */
async function resumo(texto: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(chaveServico()),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(texto)));
  return [...b.slice(0, 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function ligacao(req: Request): string {
  const ip = req.headers.get("cf-connecting-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "desconhecida";
  // Em IPv6 cada casa ou telemóvel tem um bloco /64 inteiro
  return ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
}

async function limitar(req: Request, tipo: string) {
  const l = LIMITES[tipo];
  const daLigacao = await rpc("consumir_limite", {
    p_chave: `${tipo}:${await resumo(ligacao(req))}`, p_maximo: l.ligacao, p_segundos: 3600,
  });
  // Um pedido já recusado não gasta o limite de todos
  const ok = daLigacao && await rpc("consumir_limite", {
    p_chave: `${tipo}:total`, p_maximo: l.total, p_segundos: 3600,
  });
  if (!ok) throw new Erro(429, { estado: "demasiados_pedidos" });
}

/* ---------- Workshop: dados públicos do site ---------- */
// Pode haver vários workshops abertos ao mesmo tempo: lê-se sempre o que foi pedido
const ultimaLeitura = new Map<string, number>();

async function actualizarWorkshop(id: string) {
  if (Date.now() - (ultimaLeitura.get(id) ?? 0) < 60_000) return;
  try {
    const r = await fetch(env("SITE_DADOS", SITE + "/data/site.json") + "?v=" + Date.now(),
      { signal: AbortSignal.timeout(6_000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    const w = (d.workshops || []).find((x: any) => x.id === id);
    if (!w) return; // não está no site: vale o que estiver na base
    // Data de hoje em Angola (GMT+1). Um workshop que já passou nunca fica aberto por esquecimento
    const hoje = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
    await rpc("sincronizar_workshop", {
      p: {
        id: w.id, numero: w.numero, tema: w.tema, orador: w.orador, data: w.data || "",
        hora_inicio: w.horaInicio || "", hora_fim: w.horaFim || "",
        inscricoes_abertas: w.inscricoes === "abertas" && (!w.data || w.data >= hoje),
        // Mesma regra de SiteData.valorMinimo no site
        valor_minimo: Number(w.valorMinimo ?? d.pagamento?.valorMinimo ?? 0) || 0,
      },
    });
    ultimaLeitura.set(id, Date.now());
  } catch (e) {
    // O site não respondeu: usa-se a última cópia que está na base
    console.error("site.json:", (e as Error).message);
  }
}

/* ---------- Validação ---------- */
const texto = (v: unknown): string =>
  typeof v === "string" ? v.normalize("NFC").replace(/\s+/g, " ").trim() : "";

const nomeValido = (n: string, min: number) =>
  n.length >= min && n.length <= 120 && !/[<>\p{Cc}]/u.test(n) && /\p{L}/u.test(n);

const emailValido = (e: string) => e.length <= 254 && RE_EMAIL.test(e);

function validarInscricao(c: any) {
  const d = {
    pedido_id: texto(c.pedido_id).toLowerCase(),
    workshop_id: texto(c.workshop),
    nome: texto(c.nome),
    genero: texto(c.genero),
    telefone: texto(c.telefone).replace(/[\s().-]/g, ""),
    provincia: texto(c.provincia) || null,
    pais: texto(c.pais) || "Angola",
    canal: texto(c.canal),
    email: texto(c.email).toLowerCase() || null,
    origem: texto(c.origem).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) || null,
    valor: c.valor === undefined || c.valor === null || c.valor === "" ? null : Number(c.valor),
    comprovativo_id: texto(c.comprovativo_id).toLowerCase() || null,
    consentimento_versao: texto(c.consentimento_versao).slice(0, 40),
    newsletter: c.newsletter === true,
  };
  const maus: string[] = [];
  if (!RE_UUID.test(d.pedido_id)) maus.push("pedido_id");
  if (!/^ws[0-9]{1,3}$/.test(d.workshop_id)) maus.push("workshop");
  if (!nomeValido(d.nome, 3)) maus.push("nome");
  if (d.genero !== "feminino" && d.genero !== "masculino") maus.push("genero");
  if (!/^\+[1-9]\d{7,14}$/.test(d.telefone) ||
    (d.telefone.startsWith("+244") && !/^\+2449\d{8}$/.test(d.telefone))) maus.push("telefone");
  if (d.pais === "Angola" ? !PROVINCIAS.includes(d.provincia || "") : d.provincia !== null)
    maus.push("provincia");
  if (d.pais.length < 2 || d.pais.length > 80 || /[<>\p{Cc}]/u.test(d.pais)) maus.push("pais");
  if (d.canal !== "whatsapp" && d.canal !== "email") maus.push("canal");
  if (d.email ? !emailValido(d.email) : d.canal === "email" || d.newsletter) maus.push("email");
  if (d.valor !== null && !(Number.isInteger(d.valor) && d.valor >= 1 && d.valor <= 10_000_000))
    maus.push("valor");
  if (d.comprovativo_id && !RE_UUID.test(d.comprovativo_id)) maus.push("comprovativo_id");
  if (c.consentimento !== true || !d.consentimento_versao) maus.push("consentimento");
  if (maus.length) throw new Erro(400, { estado: "campos_invalidos", campos: maus });
  return d;
}

/* ---------- Comprovativo ---------- */
function tipoReal(b: Uint8Array): string | null {
  const s = String.fromCharCode(...b.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (s.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (s.startsWith("RIFF") && s.slice(8, 12) === "WEBP") return "image/webp";
  if (s.startsWith("%PDF-")) return "application/pdf";
  return null;
}

// Confirma que o ficheiro chegou e que é mesmo uma imagem ou um PDF
async function verificarFicheiro(workshop: string, id: string) {
  const r = await armazem(`object/${BUCKET}/${workshop}/${id}`);
  if (!r.ok) {
    await r.body?.cancel();
    if (r.status >= 500) throw new Erro(503, { estado: "indisponivel" });
    throw new Erro(400, { estado: "ficheiro_invalido" });
  }
  const b = new Uint8Array(await r.arrayBuffer());
  const tipo = tipoReal(b);
  if (!tipo || b.length > MAX_FICHEIRO) throw new Erro(400, { estado: "ficheiro_invalido" });
  return { comprovativo_tipo: tipo, comprovativo_tamanho: b.length };
}

async function pedirFicheiro(req: Request, c: any) {
  const workshop = texto(c.workshop);
  const maus: string[] = [];
  if (!/^ws[0-9]{1,3}$/.test(workshop)) maus.push("workshop");
  if (!TIPOS.includes(c.tipo)) maus.push("tipo");
  if (!(Number.isInteger(c.tamanho) && c.tamanho > 0 && c.tamanho <= MAX_FICHEIRO)) maus.push("tamanho");
  if (maus.length) throw new Erro(400, { estado: "campos_invalidos", campos: maus });
  await limitar(req, "ficheiro");
  await actualizarWorkshop(workshop);
  const p = await rpc("preparar_comprovativo", { p_workshop: workshop });
  if (p.estado !== "ok") throw new Erro(409, p);
  const r = await armazem(`object/upload/sign/${BUCKET}/${p.caminho}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  if (!r.ok) {
    console.error("assinar:", r.status);
    throw new Erro(503, { estado: "indisponivel" });
  }
  // O browser envia o ficheiro com PUT para este endereço, com o Content-Type certo
  return { estado: "ok", comprovativo_id: p.id, enviar_para: `${env("SUPABASE_URL")}/storage/v1${(await r.json()).url}` };
}

/* ---------- Inscrição ---------- */
async function inscrever(req: Request, c: any) {
  const d = validarInscricao(c);
  await limitar(req, "inscricao");
  await actualizarWorkshop(d.workshop_id);
  const ficheiro = d.comprovativo_id ? await verificarFicheiro(d.workshop_id, d.comprovativo_id) : {};
  const r = await rpc("registar_inscricao", { p: { ...d, ...ficheiro } });
  if (r.estado !== "ok") throw new Erro(409, r);
  if (!r.repetido) {
    let enviar = true;
    if (d.canal === "email") {
      enviar = await rpc("consumir_limite", {
        p_chave: "email:" + await resumo(d.email!), p_maximo: 3, p_segundos: 86400,
      }).catch(() => true);
      if (!enviar) await rpc("reter_envio", { p_inscricao: r.id }).catch(() => null);
    }
    // A mensagem segue depois da resposta: se falhar, a inscrição já está gravada
    if (enviar) depois(processarEnvios(d.canal, 1, r.id));
  }
  return { estado: "ok" };
}

function depois(p: Promise<unknown>) {
  const seguro = p.catch((e) => console.error("envio:", (e as Error).message));
  (globalThis as any).EdgeRuntime?.waitUntil?.(seguro);
}

/* ---------- Mensagens ---------- */
const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho",
  "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const hora = (h: string) => h.slice(0, 5).replace(":", "h");
function dataPt(iso: string) {
  const [a, m, d] = iso.split("-").map(Number);
  return `${d} de ${MESES[m - 1]} de ${a}`;
}

// Variáveis do modelo confirmacao_inscricao (4_Modelos_WhatsApp_v2)
function variaveis(e: any): Record<string, string> {
  return {
    nome: e.nome, edicao: e.edicao, tema: e.tema, orador: e.orador, moderacao: e.moderacao,
    data: dataPt(e.data), horario: `${hora(e.hora_inicio)} - ${hora(e.hora_fim)}`,
    formato: e.formato, participacao: e.participacao, hora_entrada: hora(e.hora_entrada),
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (x) => "&#" + x.charCodeAt(0) + ";");

// O texto do modelo, sem emojis e com «por e-mail» em vez de «por WhatsApp»
export function emailConfirmacao(e: any) {
  const v = variaveis(e);
  const detalhes = [["Data", v.data], ["Horário", `${v.horario} (GMT+1)`], ["Formato", v.formato],
    ["Certificado", "Certificado digital de participação incluído"], ["Participação", v.participacao]];
  const p1 = `A sua inscrição nos Workshops Conecta | ${v.edicao}, subordinada ao tema “${v.tema}”, com ${v.orador}, está confirmada!`;
  const p2 = `A sessão conta com a moderação de ${v.moderacao}.`;
  const p3 = `O link de acesso à sessão será enviado por e-mail, mais próximo da data do evento. Recomendamos que esteja disponível a partir das ${v.hora_entrada}, para facilitar a entrada e o acolhimento dos participantes.`;
  const par = (t: string) => `<p style="margin:0 0 16px">${t}</p>`;
  const link = (u: string, t: string) => `<a href="${SITE}/${u}" style="color:#0077B6">${t}</a>`;
  return {
    subject: `Inscrição confirmada: Workshops Conecta | ${v.edicao}`,
    text: [`Olá, ${v.nome}!`, p1, p2, detalhes.map(([a, b]) => `${a}: ${b}`).join("\n"), p3,
      `Condições de participação: ${SITE}/termos.html\nProtecção de dados: ${SITE}/privacidade.html`,
      `Dúvidas ou correcções: ${CONTACTO}`, "Até breve!\nGrupo Conecta"].join("\n\n"),
    html: `<!DOCTYPE html><html lang="pt"><body style="margin:0;background:#E6ECF0;padding:24px 12px;font-family:Inter,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1f2d36">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden">
<div style="background:#005D8F;color:#fff;padding:20px 24px;font-size:20px;font-weight:700">Workshops Conecta</div>
<div style="padding:24px">${par(`Olá, ${esc(v.nome)}!`)}${par(esc(p1))}${par(esc(p2))}
<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 16px;border-left:4px solid #A0C334">${detalhes.map(([a, b]) =>
      `<tr><td style="padding:4px 12px;font-weight:700;vertical-align:top">${a}</td><td style="padding:4px 0">${esc(b)}</td></tr>`).join("")}</table>
${par(esc(p3))}${par(`${link("termos.html", "Condições de participação")} · ${link("privacidade.html", "Protecção de dados")}`)}
${par(`Dúvidas ou correcções: ${CONTACTO}`)}<p style="margin:0">Até breve!<br>Grupo Conecta</p></div></div></body></html>`,
  };
}

type Resultado = { estado: string; id_externo?: string; erro?: string; esperar?: number };

// 1, 5 e 15 minutos; depois de hora a hora; desiste à 8.ª tentativa
function repetir(e: any, erro: string, esperar?: number): Resultado {
  if (e.tentativas >= 8) return { estado: "falhou", erro };
  return { estado: "pendente", erro, esperar: esperar ?? ([60, 300, 900][e.tentativas - 1] || 3600) };
}

async function enviarEmail(e: any): Promise<Resultado> {
  const chave = env("BREVO_API_KEY");
  if (!chave) return repetir(e, "Falta o segredo BREVO_API_KEY", 3600);
  const m = emailConfirmacao(e);
  let r: Response;
  try {
    r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": chave, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        sender: REMETENTE, replyTo: REMETENTE, to: [{ email: e.email }],
        subject: m.subject, htmlContent: m.html, textContent: m.text, tags: [e.modelo],
        // A Brevo ignora a repetição da mesma chave durante 15 minutos
        headers: { idempotencyKey: e.id },
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (_) {
    // Pode ter chegado: repete-se só uma vez, dentro dos 15 minutos
    return e.tentativas === 1 ? { estado: "pendente", erro: "Sem resposta da Brevo", esperar: 60 }
      : { estado: "falhou", erro: "Sem resposta da Brevo: verificar se chegou" };
  }
  const c: any = await r.json().catch(() => ({}));
  if (r.ok) return { estado: "enviado", id_externo: c.messageId };
  const erro = `Brevo ${r.status} ${c.code || ""}`.trim();
  // Repetição de um pedido que a Brevo já tinha aceitado
  if (c.code === "duplicate_parameter") return { estado: "enviado", erro: "A Brevo já o tinha recebido" };
  // Limite diário gasto: volta a tentar de 3 em 3 horas, até ao dia seguinte
  if (r.status === 402 || c.code === "not_enough_credits") return repetir(e, erro, 10_800);
  // Chave, conta por activar, IP recusado, excesso de pedidos ou avaria: não foi enviado
  if (r.status === 401 || r.status === 403 || r.status === 429 || r.status >= 500) return repetir(e, erro);
  return { estado: "falhou", erro };
}

// Pronto, mas desligado: só corre com definicoes.whatsapp_ligado = true e com os segredos
async function enviarWhatsApp(e: any): Promise<Resultado> {
  const token = env("WHATSAPP_TOKEN"), numero = env("WHATSAPP_NUMERO_ID");
  if (!token || !numero) return repetir(e, "Faltam os segredos do WhatsApp", 3600);
  let r: Response;
  try {
    r = await fetch(`https://graph.facebook.com/${env("WHATSAPP_VERSAO", "v25.0")}/${numero}/messages`, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", recipient_type: "individual", to: e.telefone.slice(1),
        type: "template",
        template: {
          name: e.modelo, language: { code: "pt_PT" },
          components: [{
            type: "body",
            parameters: Object.entries(variaveis(e)).map(([n, t]) => ({ type: "text", parameter_name: n, text: t })),
          }],
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (_) {
    // A Meta pode ter recebido o pedido: não se repete sozinho, para não duplicar
    return { estado: "falhou", erro: "Sem resposta da Meta: verificar se chegou" };
  }
  const c: any = await r.json().catch(() => ({}));
  if (r.ok) return { estado: "enviado", id_externo: c.messages?.[0]?.id };
  const erro = `Meta ${r.status} código ${c.error?.code ?? "?"}`;
  return r.status === 429 || r.status === 401 || [4, 80007, 130429, 131056].includes(c.error?.code)
    ? repetir(e, erro) : { estado: "falhou", erro };
}

async function processarEnvios(canal: string, quantos: number, inscricao?: string) {
  const lista = await rpc("proximos_envios", { p_canal: canal, p_quantos: quantos, p_inscricao: inscricao ?? null });
  for (const e of lista) {
    const r: Resultado = e.modelo !== "confirmacao_inscricao"
      ? { estado: "falhou", erro: "Modelo ainda não suportado" }
      : canal === "email" ? await enviarEmail(e) : await enviarWhatsApp(e);
    await rpc("concluir_envio", { p: { id: e.id, ...r } });
  }
  return lista.length;
}

/* ---------- Newsletter ---------- */
async function newsletter(req: Request, c: any) {
  const nome = texto(c.nome), email = texto(c.email).toLowerCase();
  const maus: string[] = [];
  if (!nomeValido(nome, 2)) maus.push("nome");
  if (!emailValido(email)) maus.push("email");
  if (maus.length) throw new Erro(400, { estado: "campos_invalidos", campos: maus });
  await limitar(req, "newsletter");
  await rpc("subscrever_newsletter", { p_nome: nome, p_email: email });
  return { estado: "ok" };
}

async function cancelarNewsletter(req: Request, c: any) {
  const codigo = texto(c.codigo).toLowerCase();
  if (!RE_UUID.test(codigo)) throw new Erro(400, { estado: "campos_invalidos", campos: ["codigo"] });
  await limitar(req, "newsletter");
  await rpc("cancelar_newsletter", { p_codigo: codigo });
  return { estado: "ok" };
}

/* ---------- Tarefas agendadas ---------- */
async function tarefas(req: Request) {
  const chave = req.headers.get("x-chave-tarefas") || "";
  if (!chave || !(await rpc("chave_tarefas_valida", { p_chave: chave })))
    throw new Erro(401, { estado: "nao_autorizado" });
  const recuperados = await rpc("recuperar_envios");
  const emails = await processarEnvios("email", 20);
  const whatsapp = await processarEnvios("whatsapp", 20);
  const lista = await rpc("comprovativos_abandonados");
  let ficheiros = 0;
  if (lista.length) {
    const r = await armazem(`object/${BUCKET}`, {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: lista.map((x: any) => x.caminho) }),
    });
    if (r.ok) ficheiros = await rpc("esquecer_comprovativos", { p_ids: lista.map((x: any) => x.id) });
    else console.error("apagar ficheiros:", r.status);
  }
  return { estado: "ok", recuperados, emails, whatsapp, ficheiros };
}

/* ---------- Entrada ---------- */
const ROTAS: Record<string, (req: Request, corpo: any) => Promise<Record<string, unknown>>> = {
  "": inscrever,
  "/ficheiro": pedirFicheiro,
  "/newsletter": newsletter,
  "/newsletter/cancelar": cancelarNewsletter,
  "/tarefas": tarefas,
};

export async function tratar(req: Request): Promise<Response> {
  const origem = req.headers.get("origin") || "";
  const permitidas = env("ORIGENS", SITE + ",http://127.0.0.1:5500").split(",").map((x) => x.trim());
  const h: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Origin" };
  if (permitidas.includes(origem)) {
    h["Access-Control-Allow-Origin"] = origem;
    h["Access-Control-Allow-Headers"] = "content-type";
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Max-Age"] = "86400";
  }
  const responder = (estado: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status: estado, headers: h });
  try {
    const caminho = new URL(req.url).pathname.replace(/^.*?\/inscricao(?=\/|$)/, "").replace(/\/+$/, "");
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    if (req.method === "GET" && caminho === "") return responder(200, { ok: true, servico: "inscricao" });
    if (origem && !permitidas.includes(origem)) throw new Erro(403, { estado: "origem_recusada" });
    const rota = Object.hasOwn(ROTAS, caminho) ? ROTAS[caminho] : null;
    if (!rota) throw new Erro(404, { estado: "nao_existe" });
    if (req.method !== "POST") throw new Erro(405, { estado: "metodo_invalido" });
    const t = await req.text();
    if (t.length > MAX_CORPO) throw new Erro(413, { estado: "pedido_grande" });
    let corpo: any;
    try { corpo = JSON.parse(t || "{}"); } catch (_) { corpo = null; }
    if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) throw new Erro(400, { estado: "json_invalido" });
    return responder(200, await rota(req, corpo));
  } catch (e) {
    if (e instanceof Erro) return responder(e.estado, e.corpo);
    console.error("erro:", (e as Error).name, (e as Error).message);
    return responder(503, { estado: "indisponivel" });
  }
}

(globalThis as any).Deno.serve(tratar);
