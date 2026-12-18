// tela-acesa.js - mantém a tela do aparelho acesa enquanto o placar está aberto (F-025).
//
// É usado em dois lugares:
//  - placar fora da sala: carregado como <Script> em app/page.jsx; o app.js chama window.TelaAcesa.iniciar();
//  - placar da sala: importado em app/s/[id]/page.jsx (iniciar ao montar, parar ao desmontar).
//
// Como funciona:
//  1. Navegadores com a Screen Wake Lock API (Android/Chrome, iOS 16.4+): pede a trava e volta a pedir
//     quando ela é solta (bloqueio, troca de app), quando a página volta a ficar visível, quando o
//     Safari devolve a página do cache (pageshow) e a cada toque. O iOS solta a trava com frequência e
//     às vezes recusa o pedido logo ao voltar; por isso há várias novas tentativas.
//  2. Navegadores sem a API (iOS anterior a 16.4): toca em loop um vídeo mudo, sem áudio, em linha e
//     invisível, que impede o bloqueio automático. O vídeo só pode começar depois de um toque.
//     Técnica do NoSleep.js (https://github.com/richtr/NoSleep.js, licença MIT, (c) Rich Tibbett).
//     O vídeo embutido abaixo é próprio: H.264 64x64 preto, 10 s, sem faixa de áudio.
//
// Nada aqui acessa document/navigator ao carregar o arquivo (a página da sala é renderizada no servidor).
// Falhas são ignoradas em silêncio: o placar segue funcionando sem mensagem de erro.
(function (raiz, fabrica) {
  const modulo = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = modulo;
  else raiz.TelaAcesa = modulo;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VIDEO_MUDO = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAKRbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAJxAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAh10cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAJxAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAG5bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAD6AAAJxBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABZG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAASRzdGJsAAAAhHN0c2QAAAAAAAAAAQAAAHRhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAQABIAAAASAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAHmF2Y0MBQsAK/+EAB2dCwAraEJkBAARozjiAAAAAGHN0dHMAAAAAAAAAAQAAAAoAAAPoAAAAFHN0c3MAAAAAAAAAAQAAAAEAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAoAAAABAAAAPHN0c3oAAAAAAAAAAAAAAAoAAAAYAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAACQAAAAkAAAAJAAAAFHN0Y28AAAAAAAAAAQAAArkAAABxbWRhdAAAABRliISTk5OTk5OTk5OTk5OTk5OTwAAAAAVhmiIRgAAAAAVhmkIRgAAAAAVhmmIRgAAAAAVhmoIRgAAAAAVhmqIRgAAAAAVhmsIRgAAAAAVhmuIRgAAAAAVhmwIRgAAAAAVhmyIRgA==';

  let ativo = false;
  let trava = null;      // sentinela da Wake Lock atual
  let pedindo = false;   // evita dois pedidos ao mesmo tempo
  let video = null;      // elemento do vídeo (só em navegadores sem a API)
  let esperaVisivel = null;

  function temApiNativa() {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  }

  function paginaVisivel() {
    return document.visibilityState === 'visible';
  }

  // ---------- trava nativa ----------

  async function pedirTrava() {
    if (!ativo || !paginaVisivel()) return;
    if (!temApiNativa()) { tocarVideo(); return; }
    if (pedindo || (trava && !trava.released)) return;
    pedindo = true;
    try {
      const nova = await navigator.wakeLock.request('screen');
      if (!ativo) { nova.release().catch(() => {}); return; }
      trava = nova;
      nova.addEventListener('release', () => {
        if (trava !== nova) return;
        trava = null;
        // Solta pelo navegador: tenta de novo se a página ainda estiver visível.
        setTimeout(pedirTrava, 0);
      }, { once: true });
    } catch {
      // Recusado ou indisponível: só o próximo evento ou toque tenta de novo (sem laço).
      trava = null;
    } finally {
      pedindo = false;
    }
  }

  // ---------- alternativa em vídeo (sem a API) ----------

  function criarVideo() {
    const v = document.createElement('video');
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.setAttribute('muted', '');
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.setAttribute('aria-hidden', 'true');
    v.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    v.src = VIDEO_MUDO;
    document.body.appendChild(v);
    return v;
  }

  function tocarVideo() {
    if (!document.body) return;
    if (!video) video = criarVideo();
    if (!video.paused) return;
    // Sem gesto do usuário o iOS recusa; o próximo toque tenta de novo.
    const tentativa = video.play();
    if (tentativa && tentativa.catch) tentativa.catch(() => {});
  }

  // ---------- eventos ----------

  function aoMudarVisibilidade() {
    if (!paginaVisivel()) return;
    pedirTrava();
    // O iOS às vezes recusa o pedido feito logo ao voltar; tenta de novo pouco depois.
    clearTimeout(esperaVisivel);
    esperaVisivel = setTimeout(pedirTrava, 500);
  }

  function aoTocar() {
    pedirTrava();
  }

  // ---------- interface ----------

  function iniciar() {
    if (ativo || typeof document === 'undefined') return;
    ativo = true;
    document.addEventListener('visibilitychange', aoMudarVisibilidade);
    window.addEventListener('pageshow', aoMudarVisibilidade);
    // click (e não pointerdown): no iOS o gesto só vale no fim do toque, o que o vídeo exige.
    // Captura: roda mesmo que algum botão pare a propagação.
    document.addEventListener('click', aoTocar, { capture: true, passive: true });
    pedirTrava();
  }

  function parar() {
    if (!ativo) return;
    ativo = false;
    clearTimeout(esperaVisivel);
    document.removeEventListener('visibilitychange', aoMudarVisibilidade);
    window.removeEventListener('pageshow', aoMudarVisibilidade);
    document.removeEventListener('click', aoTocar, { capture: true });
    if (trava && !trava.released) trava.release().catch(() => {});
    trava = null;
    if (video) {
      video.pause();
      video.remove();
      video = null;
    }
  }

  return { iniciar, parar };
});
