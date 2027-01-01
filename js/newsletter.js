/* ============================================================
   newsletter.js — formulário da newsletter na página inicial.
   Enquanto ENDERECO estiver vazio, a secção fica escondida: não se
   mostra um formulário que não guarda nada.
   Pedido: POST em JSON { nome, email }. Qualquer resposta 2xx é sucesso.
   ============================================================ */
(function () {
  const ENDERECO = "";

  document.addEventListener("DOMContentLoaded", () => {
    const secao = document.getElementById("newsletter-section");
    if (!secao || !ENDERECO) return;
    secao.hidden = false;

    const form = document.getElementById("newsletter-form");
    const nome = document.getElementById("newsletter-nome");
    const email = document.getElementById("newsletter-email");
    const estado = document.getElementById("newsletter-estado");
    const botao = form.querySelector("button");

    function dizer(texto, tipo) {
      estado.textContent = texto;
      estado.className = "newsletter-estado " + tipo;
    }

    function invalido(campo, texto) {
      dizer(texto, "erro");
      campo.setAttribute("aria-invalid", "true");
      campo.focus();
    }

    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (botao.disabled) return;
      nome.removeAttribute("aria-invalid");
      email.removeAttribute("aria-invalid");
      if (!nome.value.trim()) return invalido(nome, "Indique o seu nome.");
      if (!email.value.trim() || !email.checkValidity())
        return invalido(email, "Indique um e-mail válido.");

      botao.disabled = true;
      dizer("A enviar…", "");
      try {
        const r = await fetch(ENDERECO, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nome: nome.value.trim(),
            email: email.value.trim(),
          }),
        });
        if (!r.ok) throw new Error("Resposta " + r.status);
        form.reset();
        dizer(
          "Subscrição realizada com sucesso. Fique atento ao seu e-mail para receber as nossas novidades.",
          "ok",
        );
      } catch (err) {
        console.error("Newsletter:", err);
        dizer(
          "Não foi possível concluir a subscrição. Tente novamente.",
          "erro",
        );
      }
      botao.disabled = false;
    });
  });
})();
