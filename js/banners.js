/* ============================================================
   banners.js — slides do topo da página inicial.
   O slide principal está escrito em index.html. Os outros vêm de
   data/site.json (ordem e estado definidos no painel, separador
   "Banners"; valores por omissão em SiteData.banners):
     workshop  o workshop activo, só com inscrições abertas
     sacolas   a imagem da campanha e o título da secção Sacolas
     livre     título, texto, imagem e botão escritos no painel
   Todo o texto é escrito com textContent (nunca innerHTML com dados).
   ============================================================ */
(function () {
  const INTERVALO = 7000;

  function criar(tag, classe, texto) {
    const el = document.createElement(tag);
    if (classe) el.className = classe;
    if (texto) el.textContent = texto;
    return el;
  }

  // Só páginas do site (pagina.html, #secção) ou links https
  function linkSeguro(link) {
    return /^(https:\/\/\S+|#[\w-]+|[\w-]+\.html([?#]\S*)?)$/i.test(link || "")
      ? link
      : "";
  }

  function criarSlide({ etiqueta, titulo, texto, imagem, botao }) {
    const slide = criar("div", "hero-slide hero-banner");
    const caixa = criar("div", "hero-banner-caixa");

    if (imagem) {
      const moldura = criar("div", "hero-banner-media");
      const img = criar("img");
      img.alt = "";
      img.src = imagem;
      img.addEventListener("error", () => moldura.remove());
      moldura.appendChild(img);
      caixa.appendChild(moldura);
    }

    const corpo = criar("div", "hero-banner-corpo");
    if (etiqueta)
      corpo.appendChild(criar("span", "hero-banner-etiqueta", etiqueta));
    corpo.appendChild(criar("h2", "hero-banner-titulo", titulo));
    if (texto) corpo.appendChild(criar("p", "hero-banner-texto", texto));
    if (botao) {
      const a = criar("a", "hero-banner-botao", botao.texto);
      a.href = botao.link;
      if (botao.contribuir) a.setAttribute("data-contribuir", "");
      if (/^https:/i.test(botao.link)) {
        a.target = "_blank";
        a.rel = "noopener";
      }
      corpo.appendChild(a);
    }
    caixa.appendChild(corpo);
    slide.appendChild(caixa);
    return slide;
  }

  const CONSTRUTORES = {
    principal: () => document.getElementById("hero-principal"),

    workshop(dados) {
      const w = SiteData.workshopPorId(dados, dados.workshopActivo);
      if (!w || w.inscricoes !== "abertas") return null;
      return criarSlide({
        etiqueta: "Workshop " + w.numero,
        titulo: w.tema,
        texto: [
          "Com " + w.orador,
          SiteData.formatarData(w.data),
          // espaços fixos, para o horário não se partir em duas linhas
          SiteData.formatarHorario(w.horaInicio, w.horaFim).replace(
            " - ",
            "\u00a0-\u2060\u00a0",
          ),
        ]
          .filter(Boolean)
          .join(" · "),
        imagem: w.imagem || "assets/images/workshop.jpg",
        botao: { texto: "Inscreva-se", link: "inscricao.html" },
      });
    },

    sacolas(dados) {
      const c = dados.campanha;
      if (!c || !c.imagem) return null;
      return criarSlide({
        titulo: "Conhecimento que gera impacto ambiental",
        imagem: c.imagem,
        botao: {
          texto: "Contribuir",
          link: "inscricao.html?contribuir=1",
          contribuir: true,
        },
      });
    },

    livre(dados, b) {
      if (!b.titulo) return null;
      const link = linkSeguro(b.botaoLink);
      return criarSlide({
        titulo: b.titulo,
        texto: b.texto,
        imagem: b.imagem,
        botao: link && b.botaoTexto ? { texto: b.botaoTexto, link } : null,
      });
    },
  };

  function botaoControlo(classe, rotulo, icone, aoClicar) {
    const b = criar("button", classe);
    b.type = "button";
    b.setAttribute("aria-label", rotulo);
    const i = criar("i", icone);
    i.setAttribute("aria-hidden", "true");
    b.appendChild(i);
    b.addEventListener("click", aoClicar);
    return b;
  }

  function ligarCarrossel(hero, pista) {
    const total = pista.children.length;
    const reduzido = window.matchMedia("(prefers-reduced-motion: reduce)");
    let actual = 0;
    let suspenso = false; // rato, dedo ou foco em cima de um slide
    let relogio = null;

    function irPara(i) {
      pista.scrollTo({
        left: ((i + total) % total) * pista.clientWidth,
        behavior: reduzido.matches ? "auto" : "smooth",
      });
    }

    const controlos = criar("div", "hero-controlos");
    const pontos = Array.from({ length: total }, (_, i) => {
      const p = criar("button", "hero-ponto");
      p.type = "button";
      p.setAttribute("aria-label", `Ver destaque ${i + 1} de ${total}`);
      p.addEventListener("click", () => manual(i));
      return p;
    });
    controlos.append(...pontos);

    // Quem escolhe um slide tem o intervalo completo para o ler
    function manual(i) {
      irPara(i);
      recomecar();
    }

    function marcar() {
      actual = Math.round(pista.scrollLeft / pista.clientWidth);
      pontos.forEach((p, i) => {
        if (i === actual) p.setAttribute("aria-current", "true");
        else p.removeAttribute("aria-current");
      });
    }

    hero.append(
      botaoControlo(
        "hero-seta hero-seta-esq",
        "Destaque anterior",
        "fa-solid fa-chevron-left",
        () => manual(actual - 1),
      ),
      botaoControlo(
        "hero-seta hero-seta-dir",
        "Destaque seguinte",
        "fa-solid fa-chevron-right",
        () => manual(actual + 1),
      ),
      controlos,
    );

    pista.addEventListener("scroll", marcar, { passive: true });
    pista.addEventListener("touchstart", () => (suspenso = true), {
      passive: true,
    });
    ["touchend", "touchcancel"].forEach((ev) =>
      pista.addEventListener(ev, () => {
        suspenso = false;
        recomecar();
      }),
    );
    pista.addEventListener("pointerenter", (ev) => {
      if (ev.pointerType === "mouse") suspenso = true;
    });
    pista.addEventListener("pointerleave", (ev) => {
      if (ev.pointerType === "mouse") suspenso = false;
    });
    pista.addEventListener("focusin", () => (suspenso = true));
    pista.addEventListener("focusout", () => (suspenso = false));

    // Roda sozinho, excepto para quem pediu menos movimento no sistema
    function recomecar() {
      clearInterval(relogio);
      if (reduzido.matches) return;
      relogio = setInterval(() => {
        if (!suspenso && !document.hidden) irPara(actual + 1);
      }, INTERVALO);
    }

    marcar();
    recomecar();
  }

  async function iniciar() {
    const hero = document.getElementById("inicio");
    const pista = document.getElementById("hero-pista");
    if (!hero || !pista) return;
    try {
      const dados = await SiteData.carregar();
      const slides = SiteData.banners(dados)
        .filter((b) => b.activo)
        .map((b) => CONSTRUTORES[b.tipo](dados, b))
        .filter(Boolean);
      if (slides.length < 2) return;
      pista.replaceChildren(...slides);
      ligarCarrossel(hero, pista);
    } catch (err) {
      // Fica só o slide principal, que já está na página
      console.error("Não foi possível carregar os banners:", err);
    }
  }

  document.addEventListener("DOMContentLoaded", iniciar);
})();
