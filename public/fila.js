// fila.js - acompanhamento da fila do sorteio.
//
// Regras:
//  - o vencedor fica em quadra por no máximo UM jogo adicional (2 jogos seguidos);
//  - quem perde vai para o final da fila;
//  - o desafiante é sempre o primeiro da fila que ainda não "jogou" nesta volta.
//
// Modos de cada fase (rodada):
//  - 'fila': times em quadra + fila de espera (dupla fixa, trio, dupla dinâmica sem rodadas);
//  - 'jogo': um único jogo por rodada, sem fila (dupla dinâmica com rodadas).
const Fila = (function () {
  'use strict';

  const CHAVE_STORAGE = 'sorteio-acompanhamento-v1';
  const CHAVE_PEDIDO_PLACAR = 'placar-encerrar-partida-v1';
  const JOGOS_SEGUIDOS_MAXIMO = 2;   // o jogo em que entrou + uma partida adicional
  const LIMITE_DESFAZER = 30;

  let plano = null;            // { unit, fases: [{ titulo, modo, times: [[nomes]] }] }
  let estado = null;           // andamento: quadra, fila, histórico e pilha de desfazer
  let linhasDoSorteio = [];    // lista pura do sorteio (para copiar/PDF depois de recarregar)
  let formularioDoSorteio = null;   // o que foi preenchido na tela no momento do sorteio
  let filaObserver = null;
  let modoSalaCompartilhada = false;
  let acaoCompartilhadaAtual = 'state.update';
  let ultimaSituacaoDoCancelamento = null;   // estado do botão "Cancelar partida" no último desenho
  // painel "Substituir jogador": fica em memória (fora do DOM) para sobreviver ao redesenho da sala.
  // { chave, sai, entra, valePara } — chave = partida em quadra quando o painel foi aberto
  let painelSubstituicao = null;
  let avisoSubstituicao = null;              // { chave, texto }: aviso mostrado no cartão da partida atual
  const TEXTO_REGRAS_DUPLA_MODELO2 = 'A fila do acompanhamento coloca primeiro quem está há mais tempo sem jogar e escolhe o parceiro priorizando duplas inéditas, equilíbrio de níveis e quem jogou menos.';
  const TIPO_FORMATO = ['trio-rotativo','trio-rotativo-modelo2','trio-fixo','dupla-dinamica','dupla-dinamica-modelo2','dupla-fixa','dupla-rodadas'];

  const $ = id => document.getElementById(id);

  function gerarIdPlano() {
    return 'sorteio-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  // ---------- acesso rápido ao que está em andamento ----------
  const faseAtual = () => estado.fases[estado.faseAtual];
  const dadosDaFase = () => plano.fases[estado.faseAtual];
  const rotulo = id => plano.unit + ' ' + (id + 1);
  const descricao = id => rotulo(id) + ': ' + dadosDaFase().times[id].join(' + ');
  const timeIncompleto = id => dadosDaFase().times[id].length < (plano.tamanho || 0);
  const chavePessoa = nome => String(nome).trim().toLocaleLowerCase('pt-BR');

  function normalizarParticipantes(){
    if(!plano) return [];
    if(!Array.isArray(plano.participantes)){
      const nomes=new Map();
      (plano.fases||[]).forEach(f=> (f.times||[]).forEach(t=> (t||[]).forEach(n=>{
        if(!nomes.has(chavePessoa(n))) nomes.set(chavePessoa(n),{n:n,g:null});
      })));
      const form=formularioDoSorteio;
      if(form){
        if(form.misto){
          (form.homens||'').split(/[,;\n]+/).map(n=>n.trim()).filter(Boolean).forEach(n=>nomes.set(chavePessoa(n),{n:n,g:'M'}));
          (form.mulheres||'').split(/[,;\n]+/).map(n=>n.trim()).filter(Boolean).forEach(n=>nomes.set(chavePessoa(n),{n:n,g:'F'}));
        }else (form.todos||'').split(/[,;\n]+/).map(n=>n.trim()).filter(Boolean).forEach(n=>nomes.set(chavePessoa(n),{n:n,g:null}));
      }
      plano.participantes=Array.from(nomes.values());
    }
    if(!plano.configuracao){
      const trio=plano.tamanho===3;
      const form=formularioDoSorteio||{};
      const tipo=trio?(form.modoTrio==='rotativo-modelo2'?'trio-rotativo-modelo2':form.modoTrio==='rotativo'?'trio-rotativo':'trio-fixo'):(form.fixa?'dupla-fixa':form.duplaModelo2?'dupla-dinamica-modelo2':form.rodadas?'dupla-rodadas':'dupla-dinamica');
      plano.configuracao={tipo:tipo,tipoTrioOriginal:trio?tipo:null,misto:form.misto===true,cap:null,permanencia:form.permanenciaVencedor!==false,rodadas:Number(form.rodadas)||0,tamanho:plano.tamanho||2};
    }
    if(!TIPO_FORMATO.includes(plano.configuracao.tipo)) plano.configuracao.tipo=plano.tamanho===3?'trio-fixo':'dupla-dinamica';
    return plano.participantes;
  }

  function inicializarGestao(){
    const stats={};
    normalizarParticipantes().forEach(p=>{stats[chavePessoa(p.n)]={espera:0,partidas:0};});
    return {ausentes:[],stats:stats,mensagem:'',aguardandoFormato:null};
  }

  function ativos(){
    const ausentes=new Set((estado?.gestao?.ausentes||[]).map(chavePessoa));
    return normalizarParticipantes().filter(p=>!ausentes.has(chavePessoa(p.n)));
  }

  // ---------- "Vencedor permanece por mais uma partida" ----------
  // Configuração única da competição, guardada em plano.configuracao.vencedorPermanece e
  // alterável a qualquer momento no cartão da quadra. Planos antigos (sem o campo) contam como ligado.
  // Os campos "permanencia" das fases (rotativo/modelo2) ficam só por compatibilidade com o link; a regra não os lê.
  function opcaoVencedorPermanece(){
    return plano?.configuracao?.vencedorPermanece !== false;
  }

  // trio rotativo (Modelo 1 ou 2) com exatamente 6 pessoas disponíveis: o vencedor sempre sai
  function permanenciaBloqueadaPorSeis(){
    const fase=faseAtual(), dados=dadosDaFase();
    const trioRotativo=fase?.modelo2 ? fase.modelo2.tamanho===3 : !!dados?.rotativo;
    return trioRotativo && ativos().length===6;
  }

  // regra aplicada a cada encerramento de partida
  function vencedorPermanece(){
    return opcaoVencedorPermanece() && !permanenciaBloqueadaPorSeis();
  }

  function alterarVencedorPermanece(marcado){
    if(!plano?.configuracao) return;
    plano.configuracao.vencedorPermanece=!!marcado;
    finalizarAcao();
    // o link "Compartilhar sorteio" passa a levar o valor atual
    if(!modoSalaCompartilhada && typeof Compartilhar!=='undefined') Compartilhar.prepararLink();
  }

  function obterStats(nome){
    const chave=chavePessoa(nome), gestao=estado.gestao;
    if(!gestao.stats[chave]) gestao.stats[chave]={espera:0,partidas:0};
    return gestao.stats[chave];
  }

  function normalizarStatsGestao(){
    if(!estado.gestao) estado.gestao=inicializarGestao();
    if(!Array.isArray(estado.gestao.ausentes)) estado.gestao.ausentes=[];
    if(!estado.gestao.stats||typeof estado.gestao.stats!=='object') estado.gestao.stats={};
    normalizarParticipantes().forEach(p=>obterStats(p.n));
  }

  function normalizarTrocaFormatoCompartilhada(){
    if(!modoSalaCompartilhada||!estado?.gestao) return;
    const fase=faseAtual(),pendente=fase?.mudancaFormatoPendente;
    if(!estado.gestao.mudancaFormatoPendente&&fase?.modelo2&&pendente&&typeof pendente==='object'){
      estado.gestao.mudancaFormatoPendente=pendente.tamanho===3?'trios':'duplas';
      delete fase.mudancaFormatoPendente;
    }
  }

  function criarEsperaRotativa(config,quadra,times){
    if(!config || config.modo!=='reservas') return null;
    const espera={}, partidas={};
    config.jogadores.forEach(p=>{
      const chave=chavePessoa(p.n);
      espera[chave]=0;
      partidas[chave]=0;
    });
    return {espera:espera,partidas:partidas};
  }

  // ---------- criação do estado ----------
  function criarEstadoDaFase(fase) {
    const ids = fase.times.map((_, indice) => indice);
    const sequencia = {};
    sequencia[ids[0]] = 1;
    sequencia[ids[1]] = 1;
    return {
      quadra: [ids[0], ids[1]],                               // os dois primeiros jogam
      // F-028: no Modelo 2 a fila de times fica sempre vazia (pote de pessoas); "preparados" de links antigos é ignorado
      fila: fase.modelo2 ? [] : (Array.isArray(fase.preparados)?fase.preparados:ids.slice(2)).map(id => ({ id: id, jogou: false })),
      sequencia: sequencia,                                   // jogos seguidos de cada time em quadra
      jogos: 0,
      vencedor: null,                                         // só usado no modo 'jogo'
      filaVisivel: 20,
      revisaoJogo: 0,
      bloqueada: false,
      modelo2: fase.modelo2||null,
      rotativoEstado: criarEsperaRotativa(fase.rotativo,[ids[0],ids[1]],fase.times)
    };
  }

  function iniciar(novoPlano, linhas, formulario)  {
    plano = novoPlano;
    if (!plano.id) plano.id = gerarIdPlano();
    linhasDoSorteio = linhas;
    formularioDoSorteio = formulario || null;
    estado = {
      faseAtual: 0,
      fases: plano.fases.map(criarEstadoDaFase),
      historico: [],
      desfazer: [],
      gestao: inicializarGestao()
    };
    salvar();
    renderizar();
  }

  function carregar() {
    try {
      const bruto = ArmazenamentoLocal.getItem(CHAVE_STORAGE);
      if (!bruto) return null;
      const salvo = JSON.parse(bruto);
      plano = salvo.plano;
      if (!plano.id) plano.id = gerarIdPlano();
      estado = salvo.estado;
      linhasDoSorteio = salvo.linhas;
      formularioDoSorteio = salvo.formulario || null;
      normalizarParticipantes();
      if(!estado.gestao) estado.gestao=inicializarGestao();
      normalizarStatsGestao();
      normalizarFilaModelo2();
      renderizar();
    return { linhas: salvo.linhas, formulario: formularioDoSorteio };
    } catch (erro) {
      return null;
    }
  }

  function salvar() {
    if (modoSalaCompartilhada) return;
    try {
      ArmazenamentoLocal.setItem(CHAVE_STORAGE, JSON.stringify({
        plano: plano,
        estado: estado,
        linhas: linhasDoSorteio,
        formulario: formularioDoSorteio
        
      }));
    } catch (erro) { /* sem localStorage (ex.: aba privada): segue sem salvar */ }
  }

  function temProgresso() {
    return !!estado && estado.historico.length > 0;
  }

  // ---------- desfazer ----------
  function guardarParaDesfazer() {
    if (!Array.isArray(estado.desfazer)) estado.desfazer = [];
    estado.desfazer.push(JSON.stringify({
      faseAtual: estado.faseAtual,
      fases: estado.fases,
      historico: estado.historico,
      gestao: estado.gestao,
      plano: plano
    }));
    if (estado.desfazer.length > LIMITE_DESFAZER) estado.desfazer.shift();
  }

  function desfazerUltimaAcao() {
    if (!Array.isArray(estado?.desfazer)) estado.desfazer = [];
    const anterior = estado.desfazer.pop();
    if (!anterior) return;
    const dados = JSON.parse(anterior);
    const opcaoAtual = opcaoVencedorPermanece();   // é uma configuração, não faz parte do que se desfaz
    estado.faseAtual = dados.faseAtual;
    estado.fases = dados.fases;
    estado.historico = dados.historico;
    if(dados.gestao) estado.gestao=dados.gestao;
    if(dados.plano) plano=dados.plano;
    if(plano.configuracao) plano.configuracao.vencedorPermanece = opcaoAtual;
    normalizarFilaModelo2();   // F-028: a pilha pode ter estados salvos antes da correção
    finalizarAcao();
  }

  // F-031: no Sortear da sala, plano e andamento são cópias separadas, e a lista de duplas/trios do Modelo 2 é
  // gravada só no andamento (fase.modelo2). Antes de enviar, a mesma lista vai também para o plano, para as duas
  // cópias da sala ficarem iguais (o placar da sala também lê do andamento: shared-session-logic.mjs).
  function copiarListasModelo2ParaOPlano() {
    (estado?.fases || []).forEach((faseDoEstado, i) => {
      const doAndamento = faseDoEstado?.modelo2, doPlano = plano?.fases?.[i]?.modelo2;
      if (!doAndamento || !doPlano || doAndamento === doPlano) return;
      normalizarUsadasPorFormato(doAndamento);
      doPlano.usadasPorFormato = structuredClone(doAndamento.usadasPorFormato);
      doPlano.usadas = doPlano.usadasPorFormato[String(doAndamento.tamanho)];
    });
  }

  function finalizarAcao() {
    if (modoSalaCompartilhada) copiarListasModelo2ParaOPlano();
    salvar();
    renderizar();
    if (modoSalaCompartilhada) {
      document.dispatchEvent(new CustomEvent('fila-snapshot-atualizado', {
        detail: { plano: structuredClone(plano), estado: structuredClone(estado), actionType: acaoCompartilhadaAtual }
      }));
      acaoCompartilhadaAtual = 'state.update';
    }
  }

  // ---------- regras da fila ----------
  // Próximo = primeiro da fila que ainda não jogou nesta volta.
  // Se todos já jogaram, começa uma nova volta (limpa as marcações).
  function retirarProximoDaFila(fase) {
    if (fase.fila.every(item => item.jogou)) {
      fase.fila.forEach(item => { item.jogou = false; });
    }
    const posicao = fase.fila.findIndex(item => !item.jogou);
    return fase.fila.splice(posicao, 1)[0].id;
  }

  function idDoProximo(fase) {
    const livre = fase.fila.find(item => !item.jogou);
    if (livre) return livre.id;
    return fase.fila.length ? fase.fila[0].id : null;
  }

  function compartilhaJogador(fase,idA,idB){
    const A=new Set((dadosDaFase().times[idA]||[]).map(chavePessoa));
    return (dadosDaFase().times[idB]||[]).some(p=>A.has(chavePessoa(p)));
  }

  // F-010: fases montadas por pessoa (dupla dinâmica Modelo 1 e trio rotativo Modelo 1), em que a
  // mesma pessoa aparece em vários times da fila. A marca pode estar só no plano (andamento recém-sorteado
  // ou salvo antes da F-010), por isso o plano também é consultado (mesmo critério da F-001).
  function faseMontaPorPessoa(fase){
    return !!(fase.dinamico || dadosDaFase().dinamico);
  }

  function retirarProximoCompativel(fase,idContra){
    for(let tentativa=0;tentativa<2;tentativa++){
      if(fase.fila.length && fase.fila.every(item=>item.jogou)) fase.fila.forEach(item=>{item.jogou=false;});
      if(tentativa===1) fase.fila.forEach(item=>{item.jogou=false;});
      const pos=fase.fila.findIndex(item=>!item.jogou && !compartilhaJogador(fase,item.id,idContra));
      if(pos>=0) return fase.fila.splice(pos,1)[0].id;
    }
    return null;
  }

  function retirarDoisCompativeis(fase){
    for(let tentativa=0;tentativa<2;tentativa++){
      if(fase.fila.length>1 && fase.fila.every(item=>item.jogou)) fase.fila.forEach(item=>{item.jogou=false;});
      for(let i=0;i<fase.fila.length;i++){
        if(fase.fila[i].jogou) continue;
        for(let j=i+1;j<fase.fila.length;j++){
          if(fase.fila[j].jogou || compartilhaJogador(fase,fase.fila[i].id,fase.fila[j].id)) continue;
          const a=fase.fila[i].id,b=fase.fila[j].id;
          fase.fila.splice(j,1); fase.fila.splice(i,1);
          return [a,b];
        }
      }
      fase.fila.forEach(item=>{item.jogou=false;});
    }
    return null;
  }

  function escolherEquipesAoVivo(fase,quantas,foraDaQuadra,tamanho,fonteParticipantes){
    const config=plano.configuracao, k=tamanho||plano.tamanho||3;
    const excluidos=new Set((foraDaQuadra||[]).map(chavePessoa));
    const restantes=(fonteParticipantes||ativos()).filter(p=>!excluidos.has(chavePessoa(p.n)));
    const prioridade=p=>{
      const stat=obterStats(p.n);
      return stat.espera*100-stat.partidas*4;
    };
    const empatados=list=>list.map(p=>({p:p,t:Math.random()})).sort((a,b)=>prioridade(b.p)-prioridade(a.p)||a.t-b.t).map(x=>x.p);
    const homens=empatados(restantes.filter(p=>p.g==='M'));
    const mulheres=empatados(restantes.filter(p=>p.g==='F'));
    if(!config.misto){
      const selecionados=empatados(restantes).slice(0,quantas*k);
      if(selecionados.length<quantas*k) return null;
      const embaralhados=selecionados.sort(()=>Math.random()-.5);
      return {equipes:Array.from({length:quantas},(_,i)=>embaralhados.slice(i*k,i*k+k))};
    }

    function montar(cap,relaxado){
      const opcoes=[];
      const buscar=(atuais)=>{
        if(atuais.length===quantas){
          const totalM=atuais.reduce((a,b)=>a+b,0),totalF=quantas*k-totalM;
          if(totalM>homens.length||totalF>mulheres.length) return;
          if(cap&&k===3){
            if(cap.exact&&!relaxado&&atuais.some(n=>n!==cap.N)) return;
            if(!cap.exact&&atuais.some(n=>n>cap.N)) return;
            if(cap.exact&&relaxado&&atuais.some(n=>n>cap.N)) return;
          }
          const ms=homens.slice(0,totalM),fs=mulheres.slice(0,totalF),equipes=[];
          let mi=0,fi=0,score=0;
          atuais.forEach(n=>{
            const equipe=[...ms.slice(mi,mi+n),...fs.slice(fi,fi+k-n)];
            mi+=n; fi+=k-n;
            score+=equipe.reduce((s,p)=>s+prioridade(p),0);
            if(equipe.some(p=>p.g==='M')&&equipe.some(p=>p.g==='F')) score+=config.misto?1000000:0;
            equipes.push(equipe);
          });
          if(quantas===2){
            const esperas=equipes.map(t=>t.reduce((s,p)=>s+obterStats(p.n).espera,0));
            score-=Math.abs(esperas[0]-esperas[1])*2;
          }
          opcoes.push({equipes,score:score+Math.random()});
          return;
        }
        for(let n=0;n<=k;n++){
          if(cap&&k===3&&!relaxado&&cap.exact&&n!==cap.N) continue;
          if(cap&&k===3&&(!cap.exact||relaxado)&&n>cap.N) continue;
          atuais.push(n); buscar(atuais); atuais.pop();
        }
      };
      buscar([]);
      return opcoes.sort((a,b)=>b.score-a.score)[0]||null;
    }
    return montar(config.cap,false)|| (config.cap&&config.cap.exact ? montar({...config.cap,exact:false},true) : null) || montar(null,true);
  }

  function atualizarEspera(fase){
    const emQuadra=new Set(fase.quadra.flatMap(id=>dadosDaFase().times[id]||[]).map(chavePessoa));
    const ausentes=new Set(estado.gestao.ausentes.map(chavePessoa));
    normalizarParticipantes().forEach(p=>{
      if(ausentes.has(chavePessoa(p.n))) return;
      const k=chavePessoa(p.n);
      const stat=obterStats(p.n);
      if(emQuadra.has(k)){ stat.espera=0; stat.partidas+=1; }
      else stat.espera+=1;
    });
  }

  function prioridadePessoa(p){
    const stat=obterStats(p.n);
    return stat.espera*100-stat.partidas*4;
  }

  function gerarCombinacoes(pessoas,tamanho){
    const saida=[];
    (function buscar(inicio,atual){
      if(atual.length===tamanho){saida.push(atual.slice());return;}
      for(let i=inicio;i<pessoas.length;i++){atual.push(pessoas[i]);buscar(i+1,atual);atual.pop();}
    })(0,[]);
    return saida;
  }

  function assinaturaEquipe(time){return (time||[]).map(chavePessoa).sort().join('|');}

  function normalizarUsadasPorFormato(modelo){
    if(!modelo.usadasPorFormato||typeof modelo.usadasPorFormato!=='object') modelo.usadasPorFormato={};
    const chave=String(modelo.tamanho);
    if(!Array.isArray(modelo.usadasPorFormato[chave])) modelo.usadasPorFormato[chave]=Array.isArray(modelo.usadas)?modelo.usadas.slice():[];
    modelo.usadas=modelo.usadasPorFormato[chave];
    return modelo.usadasPorFormato;
  }

  function gruposFixos(pessoas,tamanho,config){
    const restantes=pessoas.slice().sort((a,b)=>prioridadePessoa(b)-prioridadePessoa(a)||Math.random()-.5);
    const grupos=[];
    const max= tamanho===3 ? config.cap : null;
    const politica=capModo=>{
      const pool=restantes.slice(), saida=[];
      while(pool.length>=tamanho){
        let escolhidos=[];
        if(config.misto){
          const mulheres=pool.filter(p=>p.g==='F'), homens=pool.filter(p=>p.g==='M');
          let mMax=capModo ? capModo.N : tamanho;
          if(capModo&&capModo.exact) mMax=capModo.N;
          const minM=capModo&&capModo.exact ? capModo.N : 0;
          let candidatos=[];
          for(let n=minM;n<=Math.min(mMax,tamanho,homens.length);n++){
            if(mulheres.length<tamanho-n) continue;
            const ms=homens.slice(0,n),fs=mulheres.slice(0,tamanho-n);
            if(ms.length+fs.length===tamanho) candidatos.push([...ms,...fs]);
          }
          candidatos.sort((a,b)=>{
            const ma=a.some(p=>p.g==='M')&&a.some(p=>p.g==='F'),mb=b.some(p=>p.g==='M')&&b.some(p=>p.g==='F');
            return Number(mb)-Number(ma)||b.reduce((s,p)=>s+prioridadePessoa(p),0)-a.reduce((s,p)=>s+prioridadePessoa(p),0);
          });
          escolhidos=candidatos[0]||[];
        }else escolhidos=pool.slice(0,tamanho);
        if(escolhidos.length<tamanho) escolhidos=pool.slice(0,tamanho);
        if(escolhidos.length<tamanho) break;
        saida.push(escolhidos);
        const used=new Set(escolhidos.map(p=>chavePessoa(p.n)));
        for(let i=pool.length-1;i>=0;i--) if(used.has(chavePessoa(pool[i].n))) pool.splice(i,1);
      }
      return saida;
    };
    if(max&&config.misto&&max.exact){
      const exact=politica(max);
      if(exact.length>=2) return exact;
      const loose=politica({...max,exact:false});
      if(loose.length>=2) return loose;
      return politica(null);
    }
    return politica(max);
  }

  function timesHistoricos(){
    const usados={};
    (estado?.historico||[]).filter(j=>!j.cancelada).forEach(j=>[j.vencedores||[],j.perdedores||[]].forEach(t=>{
      const k=assinaturaEquipe(t);usados[k]=(usados[k]||0)+1;
    }));
    return usados;
  }

  function gerarFilaDinamica(pessoas,tamanho,config,fase){
    const current=new Set((fase?.quadra||[]).map(id=>assinaturaEquipe(dadosDaFase().times[id]||[])));
    const hist=timesHistoricos();
    let times=gerarCombinacoes(pessoas,tamanho);
    if(tamanho===3&&config.cap){
      times=times.filter(t=>{
        const homens=t.filter(p=>p.g==='M').length;
        return config.cap.exact ? homens===config.cap.N : homens<=config.cap.N;
      });
    }
    return times.filter(t=>!current.has(assinaturaEquipe(t.map(p=>p.n))))
      .map(t=>({t,used:hist[assinaturaEquipe(t.map(p=>p.n))]||0,score:t.reduce((s,p)=>s+prioridadePessoa(p),0)+((t.some(p=>p.g==='M')&&t.some(p=>p.g==='F')&&config.misto)?1000000:0)+Math.random()}))
      .sort((a,b)=>a.used-b.used||b.score-a.score).map(x=>x.t.map(p=>p.n));
  }

  function gerarCombinacoesModelo2(pessoas,tamanho,cap){
    if(tamanho===3&&cap){
      const homens=pessoas.filter(p=>p.g==='M').length,mulheres=pessoas.length-homens;
      const possivel=cap.exact?homens>=cap.N&&mulheres>=3-cap.N:Array.from({length:Math.min(cap.N,3)+1},(_,n)=>n).some(n=>homens>=n&&mulheres>=3-n);
      if(!possivel) return [];
    }
    const saida=[],pool=pessoas.slice();
    for(let i=pool.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[pool[i],pool[j]]=[pool[j],pool[i]];}
    (function buscar(inicio,atual){
      if(saida.length>=2000) return;
      if(atual.length===tamanho){
        if(tamanho!==3||!cap){saida.push(atual.slice());return;}
        const homens=atual.filter(p=>p.g==='M').length;
        if(cap.exact?homens===cap.N:homens<=cap.N) saida.push(atual.slice());
        return;
      }
      for(let i=inicio;i<pool.length&&saida.length<2000;i++){atual.push(pool[i]);buscar(i+1,atual);atual.pop();}
    })(0,[]);
    return saida;
  }

  function atualizarListaCompartilhadaModelo2(fase){
    if(!fase?.modelo2) return;
    const modelo=fase.modelo2;
    const participantes=ativos();
    let combinacoes;
    modelo.jogadores=participantes.map(p=>({...p}));
    if(modelo.tamanho===2){
      // duplas: com misto, só as mistas; ordem sem pessoa repetida entre vizinhas, começando pela quadra
      const possiveis=DuplasModelo2.gerarDuplasPossiveis(participantes,modelo.misto).map(t=>t.map(p=>p.n));
      const emQuadra=fase.quadra.map(id=>dadosDaFase().times[id]||[]).filter(t=>t.length===2);
      const ordenadas=DuplasModelo2.ordenarListaReferencia(possiveis,emQuadra).slice(0,2000);
      const porNome=new Map(participantes.map(p=>[chavePessoa(p.n),p]));
      combinacoes=ordenadas.map(t=>t.map(n=>porNome.get(chavePessoa(n))||{n:n,g:null}));
      modelo.totalCombinacoes=DuplasModelo2.totalDeDuplas(participantes,modelo.misto);
    }else{
      combinacoes=gerarCombinacoesModelo2(participantes,modelo.tamanho,modelo.cap);
      modelo.totalCombinacoes=participantes.length*(participantes.length-1)*(participantes.length-2)/6;
    }
    modelo.combinacoesCompartilhadas=combinacoes.map(time=>time.map(p=>p.n));
    dadosDaFase().modelo2=modelo;
    if(!linhasDoSorteio.some(linha=>linha[0]==='model2-header')) return;
    const config=plano.configuracao;
    const modo=modelo.tamanho===3?'Trio montado na hora':'Dupla montada na hora';
    const linhas=[
      ['title','Sorteio de times'],
      ['m','Filtros: '+modo+' | Priorizar misto: '+(modelo.misto?'sim':'não')+' | '+participantes.length+' jogadores'+(modelo.tamanho===3&&modelo.cap?' | Máx. de homens por time: '+modelo.cap.N+(modelo.cap.exact?' (exato)':' (até o máximo)'):'')],
      ['h','JOGO ATUAL · Jogo '+((fase.jogos||0)+1)],
      ['t',plano.unit+' 1: '+(dadosDaFase().times[fase.quadra[0]]||[]).join(' + ')],
      ['t','          vs.'],
      ['t',plano.unit+' 2: '+(dadosDaFase().times[fase.quadra[1]]||[]).join(' + ')],
      ['model2-header','COMBINAÇÕES POSSÍVEIS (ordem de referência; a fila do app é montada durante os jogos)']
    ];
    combinacoes.forEach((time,i)=>linhas.push(['q',plano.unit+' '+(i+1)+': '+time.map(p=>p.n).join(' + ')]));
    linhas.push(['m',(modelo.totalCombinacoes>2000?'Lista compartilhada limitada a 2.000 composições de '+modelo.totalCombinacoes.toLocaleString('pt-BR')+' possíveis. ':modelo.totalCombinacoes.toLocaleString('pt-BR')+' combinações possíveis. ')+(modelo.tamanho===2?TEXTO_REGRAS_DUPLA_MODELO2:'A fila do acompanhamento prioriza quem está há mais tempo sem jogar e tenta evitar repetir formações ainda não usadas.')]);
    linhas.push(['m','As próximas equipes serão definidas quando a partida atual terminar.']);
    const vencedorModelo2=modelo.tamanho===3?'O trio vencedor':'A dupla vencedora';
    linhas.push(['m',vencedorPermanece()?vencedorModelo2+' permanece por mais uma partida e depois sai da quadra.':vencedorModelo2+' sai da quadra após a partida.']);
    const corpo=linhas.map(linha=>linha[1]).join('|');
    let hash=5381;
    for(const caractere of corpo) hash=((hash<<5)+hash+caractere.charCodeAt(0))>>>0;
    linhas.push(['sig','Sorteio gerado pelo app BolleyVall Placar em '+new Date().toLocaleString('pt-BR')+' | Assinatura BVP-'+hash.toString(16).toUpperCase().padStart(8,'0')]);
    linhasDoSorteio=linhas;
    window.dispatchEvent(new CustomEvent('fila-sorteio-atualizado',{detail:{linhas:linhas}}));
  }

  // ---------- Dupla Modelo 2: regras de prioridade (duplas-modelo2.js) ----------
  function niveisDoPlano(){
    if(!plano.niveis||typeof plano.niveis!=='object') plano.niveis={};
    return plano.niveis;
  }
  function nivelDoParticipante(nome){ return DuplasModelo2.nivelDe(niveisDoPlano(),nome); }

  // duplas que já venceram alguma partida (usado na regra 6)
  function duplasVencedoras(){
    const chaves=new Set();
    (estado?.historico||[]).forEach(jogo=>{
      if(jogo.cancelada) return;
      if(Array.isArray(jogo.vencedores)&&jogo.vencedores.length===2) chaves.add(DuplasModelo2.chaveDupla(jogo.vencedores));
    });
    return chaves;
  }

  // F-028: opções comuns da montagem do Modelo 2 (regras em duplas-modelo2.js, as mesmas da sala)
  function opcoesDaMontagemModelo2(fase){
    const modelo=fase.modelo2;
    normalizarUsadasPorFormato(modelo);
    return {
      ativos:ativos(),
      tamanho:modelo.tamanho,
      misto:!!modelo.misto,
      cap:modelo.tamanho===3?(modelo.cap||null):null,
      niveis:niveisDoPlano(),
      estatisticas:nome=>obterStats(nome),
      usadas:modelo.usadas||[],
      vencedoras:duplasVencedoras(),
      evitarJuntos:DuplasModelo2.timesPerdedoresSemJogar(estado.historico)   // quem perdeu e ainda não voltou a jogar
    };
  }

  // dois times entre as pessoas informadas (quadra refeita ou troca de formato)
  function escolherFormacoesModelo2(fase,pessoas,quantas){
    if(!fase.modelo2||quantas<1) return [];
    const opcoes={...opcoesDaMontagemModelo2(fase),pessoas:pessoas,quantas:quantas};
    return fase.modelo2.tamanho===3?DuplasModelo2.escolherTrios(opcoes):DuplasModelo2.escolherDuplas(opcoes);
  }

  function adicionarTimeModelo2(fase,time){
    const assinatura=assinaturaEquipe(time.map(p=>p.n));
    let id=dadosDaFase().times.findIndex(timeExistente=>assinaturaEquipe(timeExistente)===assinatura);
    if(id<0){id=dadosDaFase().times.length;dadosDaFase().times.push(time.map(p=>p.n));}
    fase.sequencia[id]=0;
    normalizarUsadasPorFormato(fase.modelo2);
    // F-030: dupla, uma chave por entrada em quadra (contagem); trio, só se ainda não estiver na lista. A mesma
    // gravação da sala (shared-session-logic.mjs/addModel2Team)
    DuplasModelo2.registrarEntradaModelo2(fase.modelo2,time.map(p=>p.n));
    return id;
  }

  // F-028: fim da partida no Modelo 2. O time que entra é montado agora, com o pote de pessoas (todas as ativas
  // fora da quadra, inclusive quem acabou de perder). Mesma regra no placar da sala (finishLocalMatch em app/s/[id]/page.jsx).
  // cancelada: os dois times saem e entram dois novos (cancelamento de partida, F-001)
  function atualizarFilaModelo2DepoisDoJogo(fase,idVencedor,{cancelada=false}={}){
    marcarFormacoesAtuaisUsadasModelo2(fase);
    const idPerdedor=fase.quadra[0]===idVencedor?fase.quadra[1]:fase.quadra[0];
    const nomes=id=>(dadosDaFase().times[id]||[]).slice();   // já com os donos de volta às vagas (F-002)
    const permanece=!cancelada&&vencedorPermanece()&&(fase.sequencia[idVencedor]||1)<JOGOS_SEGUIDOS_MAXIMO;
    fase.fila=[];
    const entram=DuplasModelo2.proximaPartidaModelo2({
      ...opcoesDaMontagemModelo2(fase),
      caso:cancelada?'cancelada':permanece?'fica':'sai',
      vencedor:nomes(idVencedor),
      perdedor:nomes(idPerdedor)
    });
    if(!entram){
      fase.bloqueada=true;estado.gestao.mensagem='Não foi possível formar duas equipes para a próxima partida. Reative ou adicione participantes para continuar.';return;
    }
    if(permanece){
      const desafiante=adicionarTimeModelo2(fase,entram[0]);
      fase.quadra=[idVencedor,desafiante];
      fase.sequencia[idVencedor]=(fase.sequencia[idVencedor]||1)+1;
      fase.sequencia[desafiante]=1;
    }else{
      fase.quadra=entram.map(time=>adicionarTimeModelo2(fase,time));
      fase.quadra.forEach(id=>{fase.sequencia[id]=1;});
    }
    fase.bloqueada=false;
    estado.gestao.mensagem='';
  }

  // F-028: acompanhamentos, links e salas de antes da correção podem ter times preparados na fila do Modelo 2.
  // As pessoas deles voltam ao pote (que é derivado de quem não está em quadra) com a espera que tinham.
  function normalizarFilaModelo2(){
    if(!plano||!estado||!Array.isArray(estado.fases)) return;
    estado.fases.forEach((fase,indice)=>{
      if(fase&&(fase.modelo2||plano.fases?.[indice]?.modelo2)&&Array.isArray(fase.fila)&&fase.fila.length) fase.fila=[];
    });
  }

  function adicionarTimesNaFila(fase,times){
    fase.fila=[];
    times.forEach(time=>{
      const id=dadosDaFase().times.length;
      dadosDaFase().times.push(time);
      fase.sequencia[id]=0;
      fase.fila.push({id:id,jogou:false});
    });
    fase.filaVisivel=20;
  }

  function reconstruirFila(fase,redesenharQuadra,forcarDuplas=false){
    const config=plano.configuracao, participantes=ativos(), k=plano.tamanho;
    const precisaTrio=String(config.tipo).startsWith('trio-');
    if((precisaTrio&&participantes.length<6)||forcarDuplas){
      config.tipoTrioOriginal=config.tipoTrioOriginal||config.tipo;
      config.tipo=config.tipo==='trio-rotativo-modelo2'?'dupla-dinamica-modelo2':'dupla-dinamica';
      plano.unit='Dupla';plano.tamanho=2;
      fase.rotativo=null;fase.dinamico=true;fase.modo='fila';dadosDaFase().modo='fila';dadosDaFase().rotativo=null;dadosDaFase().dinamico=true;
      if(config.tipo==='dupla-dinamica-modelo2'){
        const modelo=fase.modelo2||{tamanho:2,usadas:[]}, usadasPorFormato=normalizarUsadasPorFormato(modelo);
        usadasPorFormato[String(modelo.tamanho)]=modelo.usadas.slice();
        if(!Array.isArray(usadasPorFormato['2'])) usadasPorFormato['2']=[];
        Object.assign(modelo,{tamanho:2,jogadores:participantes.map(p=>({...p})),misto:config.misto,cap:null,permanencia:true,totalCombinacoes:participantes.length*(participantes.length-1)/2,combinacoesCompartilhadas:[],usadas:usadasPorFormato['2'],usadasPorFormato});
        fase.modelo2=modelo;
      }
      {
        const formados=participantes.length>=4?(fase.modelo2?escolherFormacoesModelo2(fase,participantes,2):escolherEquipesAoVivo(fase,2,[],2,participantes)):null;
        if(!formados||(fase.modelo2?formados.length<2:!formados.equipes)){fase.bloqueada=true;fase.quadra=[fase.quadra[0],fase.quadra[1]];fase.revisaoJogo=(fase.revisaoJogo||0)+1;adicionarTimesNaFila(fase,[]);if(fase.modelo2)atualizarListaCompartilhadaModelo2(fase);return false;}
        fase.bloqueada=false;
        fase.quadra=(fase.modelo2?formados:formados.equipes).map(time=>{
          const id=fase.modelo2?adicionarTimeModelo2(fase,time):adicionarTrioAoPlano(fase,time);fase.sequencia[id]=1;return id;
        });
        fase.revisaoJogo=(fase.revisaoJogo||0)+1;
      }
      if(fase.modelo2){fase.fila=[];atualizarListaCompartilhadaModelo2(fase);}
      else adicionarTimesNaFila(fase,gerarFilaDinamica(participantes,2,config,fase));
      if(estado.faseAtual<plano.fases.length-1) atualizarFuturasRodadas(estado.faseAtual);
      return true;
    }

    if(participantes.length<4){
      fase.fila=[];fase.bloqueada=!!redesenharQuadra;
      estado.gestao.mensagem='Não é possível montar partidas com menos de quatro pessoas disponíveis.';
      if(fase.modelo2) atualizarListaCompartilhadaModelo2(fase);
      return false;
    }

    if(config.tipo==='trio-rotativo-modelo2'||config.tipo==='dupla-dinamica-modelo2'){
      const tamanho=plano.tamanho;
      fase.modelo2=fase.modelo2||{tamanho:tamanho,usadas:[]};
      const usadasPorFormato=normalizarUsadasPorFormato(fase.modelo2);
      usadasPorFormato[String(fase.modelo2.tamanho)]=fase.modelo2.usadas.slice();
      if(!Array.isArray(usadasPorFormato[String(tamanho)])) usadasPorFormato[String(tamanho)]=[];
      fase.modelo2.usadas=usadasPorFormato[String(tamanho)];
      Object.assign(fase.modelo2,{tamanho:tamanho,jogadores:participantes.map(p=>({...p})),misto:config.misto,cap:tamanho===3?config.cap:null,permanencia:tamanho===3?(participantes.length===6?false:config.permanencia):true,totalCombinacoes:participantes.length*(participantes.length-1)*(tamanho===3?participantes.length-2:1)/(tamanho===3?6:2)});
      fase.dinamico=true;fase.rotativo=null;dadosDaFase().rotativo=null;dadosDaFase().dinamico=true;
      if(redesenharQuadra){
        const times=escolherFormacoesModelo2(fase,participantes,2);
        if(times.length<2){fase.bloqueada=true;fase.revisaoJogo=(fase.revisaoJogo||0)+1;adicionarTimesNaFila(fase,[]);return false;}
        fase.bloqueada=false;
        fase.quadra=times.map(time=>{const id=adicionarTimeModelo2(fase,time);fase.sequencia[id]=1;return id;});
        fase.revisaoJogo=(fase.revisaoJogo||0)+1;
      }
      fase.fila=[];   // F-028: pote de pessoas; o próximo time é montado no fim da partida
      atualizarListaCompartilhadaModelo2(fase);
      return !fase.bloqueada;
    }

    if(redesenharQuadra){
      const times=escolherEquipesAoVivo(fase,2,[],k);
      if(!times){
        fase.bloqueada=true;fase.revisaoJogo=(fase.revisaoJogo||0)+1;
        adicionarTimesNaFila(fase,[]);return false;
      }
      fase.bloqueada=false;
      fase.quadra=times.equipes.map(time=>{const id=adicionarTrioAoPlano(fase,time);fase.sequencia[id]=1;return id;});
      fase.revisaoJogo=(fase.revisaoJogo||0)+1;
    }

    if(config.tipo==='trio-rotativo'){
      const total=participantes.length*(participantes.length-1)*(participantes.length-2)/6;
      const completo=participantes.length%3===0&&total<=2000;
      fase.rotativo={modo:completo?'completo':'reservas',jogadores:participantes.map(p=>({...p})),misto:config.misto,cap:config.cap,permanencia:participantes.length===6?false:config.permanencia,combinacoesCompletas:completo,totalCombinacoes:total};
      fase.dinamico=true;dadosDaFase().rotativo=fase.rotativo;dadosDaFase().dinamico=true;
      fase.rotativoEstado={espera:{},partidas:{}};
      participantes.forEach(p=>{const k=chavePessoa(p.n),stat=obterStats(p.n);fase.rotativoEstado.espera[k]=stat.espera;fase.rotativoEstado.partidas[k]=stat.partidas;});
      adicionarTimesNaFila(fase,completo?gerarFilaDinamica(participantes,3,config,fase):[]);
    }else if(config.tipo==='dupla-dinamica'){
      fase.rotativo=null;fase.dinamico=true;dadosDaFase().rotativo=null;dadosDaFase().dinamico=true;
      adicionarTimesNaFila(fase,gerarFilaDinamica(participantes,2,config,fase));
    }else{
      fase.rotativo=null;fase.dinamico=false;dadosDaFase().rotativo=null;dadosDaFase().dinamico=false;
      // quem está em quadra e quem volta a ela no fim da partida (dono de vaga) não entra em time novo da fila
      const nomesQuadra=nomesReservadosParaAQuadra(fase);
      const fora=participantes.filter(p=>!nomesQuadra.has(chavePessoa(p.n)));
      adicionarTimesNaFila(fase,gruposFixos(fora,k,config).map(t=>t.map(p=>p.n)));
    }
    return !fase.bloqueada;
  }

  function atualizarFuturasRodadas(indiceAtual){
    if(plano.configuracao.tipo==='dupla-dinamica'){
      const duplas=gerarCombinacoes(ativos(),2).map(t=>t.map(p=>p.n));
      if(duplas.length<2){plano.fases.splice(indiceAtual+1);estado.fases.splice(indiceAtual+1);return;}
      const faseNova={titulo:'Dupla com fila pronta',modo:'fila',times:duplas,dinamico:true,rotativo:null};
      plano.fases.splice(indiceAtual+1,plano.fases.length,faseNova);
      estado.fases.splice(indiceAtual+1,estado.fases.length-indiceAtual-1,criarEstadoDaFase(faseNova));
      return;
    }
    if(plano.configuracao.tipo==='trio-rotativo'){
      const jogadores=ativos(), total=jogadores.length*(jogadores.length-1)*(jogadores.length-2)/6;
      const completo=jogadores.length%3===0&&total<=2000;
      const times=completo?gerarCombinacoes(jogadores,3).map(t=>t.map(p=>p.n)):
        (escolherEquipesAoVivo(faseAtual(),2,[],3)?.equipes||[]).map(t=>t.map(p=>p.n));
      if(times.length<2){plano.fases.splice(indiceAtual+1);estado.fases.splice(indiceAtual+1);return;}
      const faseNova={titulo:'Trio com fila pronta',modo:'fila',times:times,dinamico:true,rotativo:{modo:completo?'completo':'reservas',jogadores:jogadores.map(p=>({...p})),misto:plano.configuracao.misto,cap:plano.configuracao.cap,permanencia:jogadores.length===6?false:plano.configuracao.permanencia,combinacoesCompletas:completo,totalCombinacoes:total}};
      plano.fases.splice(indiceAtual+1,plano.fases.length,faseNova);
      estado.fases.splice(indiceAtual+1,estado.fases.length-indiceAtual-1,criarEstadoDaFase(faseNova));
      return;
    }
    if(plano.configuracao.tipo!=='dupla-rodadas'&&plano.configuracao.tipo!=='trio-fixo'&&plano.configuracao.tipo!=='dupla-fixa') return;
    const tamanho=plano.tamanho, config=plano.configuracao;
    for(let i=indiceAtual+1;i<plano.fases.length;i++){
      const grupos=gruposFixos(ativos(),tamanho,config).map(t=>t.map(p=>p.n));
      if(grupos.length<2){
        plano.fases.splice(i);estado.fases.splice(i);break;
      }
      plano.fases[i]={titulo:'Rodada '+(i+1),modo:'jogo',times:grupos.slice(0,2)};
      estado.fases[i]=criarEstadoDaFase(plano.fases[i]);
    }
  }

  function atualizarProgramacaoAposParticipantes({novoJogo=false}={}){
    const fase=faseAtual();
    if(!fase) return;
    if(fase.mudancaFormatoPendente){
      if(fase.modelo2&&fase.mudancaFormatoPendente.tamanho===3&&ativos().length<6){
        delete fase.mudancaFormatoPendente;
        estado.gestao.mensagem='A mudança para trios foi cancelada: são necessárias pelo menos 6 pessoas disponíveis.';
      }
      if(fase.modelo2&&dadosDaFase().modo==='fila'){
        reconstruirFila(fase,false);
        return;
      }
      if(dadosDaFase().modo==='jogo') atualizarFuturasRodadas(estado.faseAtual);
      return;
    }
    const antigoTipo=plano.configuracao.tipo;
    if(dadosDaFase().modo==='jogo'){
      atualizarFuturasRodadas(estado.faseAtual);
      if(ativos().length<4) estado.gestao.mensagem='Não é possível montar partidas futuras com menos de quatro pessoas disponíveis.';
      if(novoJogo) fase.revisaoJogo=(fase.revisaoJogo||0)+1;
      return;
    }
    reconstruirFila(fase,novoJogo||fase.bloqueada);
    if(antigoTipo==='dupla-rodadas'||antigoTipo==='trio-fixo') atualizarFuturasRodadas(estado.faseAtual);
  }

  function agendarTrocaFormatoModelo2(tamanho,{salvarDesfazer=true}={}){
    const fase=faseAtual(),config=plano.configuracao;
    if(!fase?.modelo2||!['dupla-dinamica-modelo2','trio-rotativo-modelo2'].includes(config.tipo)) return false;
    if(ativos().length<tamanho*2){
      if(salvarDesfazer) guardarParaDesfazer();
      estado.gestao.mensagem='Não é possível mudar para '+(tamanho===3?'trios':'duplas')+' sem pelo menos '+(tamanho*2)+' pessoas disponíveis.';
      finalizarAcao();
      return false;
    }
    if(salvarDesfazer) guardarParaDesfazer();
    const tipo=tamanho===3?'trio-rotativo-modelo2':'dupla-dinamica-modelo2';
    if(modoSalaCompartilhada){
      estado.gestao.mudancaFormatoPendente=tamanho===3?'trios':'duplas';
      estado.gestao.mensagem='A próxima partida será em '+(tamanho===3?'trios':'duplas')+'. A partida atual não será alterada.';
      if(salvarDesfazer) finalizarAcao();
      return true;
    }
    fase.mudancaFormatoPendente={tamanho,tipo,unit:tamanho===3?'Trio':'Dupla'};
    estado.gestao.mensagem='A próxima partida será em '+(tamanho===3?'trios':'duplas')+'. A partida atual não será alterada.';
    if(salvarDesfazer) finalizarAcao();
    return true;
  }

  function cancelarTrocaFormatoModelo2(){
    const fase=faseAtual();
    if(modoSalaCompartilhada&&fase?.modelo2&&estado.gestao?.mudancaFormatoPendente){
      guardarParaDesfazer();
      estado.gestao.mudancaFormatoPendente=null;
      estado.gestao.mensagem='Mudança de formato cancelada. A competição continua em '+(fase.modelo2.tamanho===3?'trios.':'duplas.');
      finalizarAcao();
      return true;
    }
    if(!fase?.mudancaFormatoPendente||!fase.modelo2) return false;
    guardarParaDesfazer();
    delete fase.mudancaFormatoPendente;
    estado.gestao.mensagem='Mudança de formato cancelada. A competição continua em '+(fase.modelo2.tamanho===3?'trios.':'duplas.');
    finalizarAcao();
    return true;
  }

  // F-030: o time em quadra já foi gravado na entrada (adicionarTimeModelo2). Aqui só grava o que falta (competições
  // e salas de antes da F-030), sem repetir: não conta de novo o vencedor que fica.
  function marcarFormacoesAtuaisUsadasModelo2(fase){
    if(!fase?.modelo2) return;
    const modelo=fase.modelo2;
    normalizarUsadasPorFormato(modelo);
    fase.quadra.forEach(id=>{
      const assinatura=assinaturaEquipe(dadosDaFase().times[id]||[]);
      if(assinatura&&!modelo.usadas.includes(assinatura)) modelo.usadas.push(assinatura);
    });
  }

  function aplicarTrocaFormatoModelo2(fase){
    const pendente=fase?.mudancaFormatoPendente;
    if(!pendente||!fase.modelo2) return false;
    const modelo=fase.modelo2,config=plano.configuracao;
    const usadasPorFormato=normalizarUsadasPorFormato(modelo);
    usadasPorFormato[String(modelo.tamanho)]=modelo.usadas.slice();
    if(!Array.isArray(usadasPorFormato[String(pendente.tamanho)])) usadasPorFormato[String(pendente.tamanho)]=[];
    config.tipo=pendente.tipo;
    if(pendente.tamanho===3){
      config.tipoTrioOriginal='trio-rotativo-modelo2';
      if(typeof config.permanencia!=='boolean') config.permanencia=true;
    }
    plano.tamanho=pendente.tamanho;
    plano.unit=pendente.unit;
    modelo.tamanho=pendente.tamanho;
    modelo.usadas=usadasPorFormato[String(pendente.tamanho)];
    modelo.permanencia=pendente.tamanho===3?(ativos().length===6?false:config.permanencia):true;
    modelo.cap=pendente.tamanho===3?config.cap:null;
    fase.dinamico=true;
    fase.modo='fila';
    dadosDaFase().modo='fila';
    delete fase.mudancaFormatoPendente;
    return true;
  }

  function alternarFormatoModelo2(){
    const fase=faseAtual();
    if(!fase?.modelo2) return;
    if(modoSalaCompartilhada?!!estado.gestao?.mudancaFormatoPendente:!!fase.mudancaFormatoPendente){cancelarTrocaFormatoModelo2();return;}
    const proximo=fase.modelo2.tamanho===3?2:3;
    agendarTrocaFormatoModelo2(proximo);
  }

  function solicitarRetornoParaTrio(){
    const config=plano.configuracao;
    if(!config.tipoTrioOriginal||ativos().length<6||String(config.tipo).startsWith('trio-')) return false;
    if(!confirm('Há participantes suficientes para voltar ao formato de trios. Deseja refazer os próximos sorteios em trios?')) return false;
    if(config.tipo==='dupla-dinamica-modelo2') return agendarTrocaFormatoModelo2(3,{salvarDesfazer:false});
    config.tipo=config.tipoTrioOriginal;
    plano.tamanho=3;plano.unit='Trio';
    const fase=faseAtual();fase.mudancaFormatoPendente=true;
    estado.gestao.mensagem='O jogo atual continua em duplas. Os próximos sorteios voltarão para trios.';
    return true;
  }

  function concluirRetornoParaTrio(){
    const fase=faseAtual();
    if(!fase?.mudancaFormatoPendente) return false;
    delete fase.mudancaFormatoPendente;
    fase.dinamico=plano.configuracao.tipo==='trio-rotativo';
    fase.modo='fila';dadosDaFase().modo='fila';
    reconstruirFila(fase,true);
    estado.gestao.mensagem='Os próximos jogos foram refeitos em trios.';
    return true;
  }

  function substituirAusentesNaPartida(fase,dados){
    if(!['fila','jogo'].includes(dados.modo)) return {substitutos:[],semReserva:[],refez:false};
    const ausentes=new Set(estado.gestao.ausentes.map(chavePessoa));
    const ausentesEmQuadra=fase.quadra.flatMap(id=>dados.times[id]||[]).filter(n=>ausentes.has(chavePessoa(n)));
    if(!ausentesEmQuadra.length) return {substitutos:[],semReserva:[],refez:false};

    const noJogo=new Set(fase.quadra.flatMap(id=>dados.times[id]||[]).map(chavePessoa));
    // F-014: quem tem vaga guardada na partida (volta no fim) fica por último na escolha
    const vagas=vagasDaFase(fase), donos=new Set(Object.values(vagas).map(chavePessoa));
    const reservas=ativos().filter(p=>!noJogo.has(chavePessoa(p.n)))
      .sort((a,b)=>donos.has(chavePessoa(a.n))-donos.has(chavePessoa(b.n))
        ||obterStats(b.n).espera-obterStats(a.n).espera
        ||obterStats(a.n).partidas-obterStats(b.n).partidas
        ||Math.random()-.5);
    const tamanho=(dados.times[fase.quadra[0]]||[]).length;
    if(tamanho===3&&(reservas.length<ausentesEmQuadra.length||ativos().length<6)){
      reconstruirFila(fase,true,true);
      return {substitutos:[],semReserva:[],refez:true};
    }

    let proximaReserva=0;
    const substituidos=[],semReserva=[];
    fase.quadra.forEach(id=>{
      const time=dados.times[id].slice();
      time.forEach((nome,posicao)=>{
        if(!ausentes.has(chavePessoa(nome))) return;
        const reserva=reservas[proximaReserva++];
        if(reserva){time[posicao]=reserva.n;substituidos.push({ausente:nome,reserva:reserva.n});}
        else semReserva.push(nome);
      });
      dados.times[id]=time;
    });
    const definitivas=vagasCobertasPorDonos(fase,dados,vagas,substituidos);
    return {substitutos:substituidos,semReserva:semReserva,refez:false,definitivas:definitivas};
  }

  // F-014: se quem cobriu uma ausência tinha vaga guardada, a troca dele vira definitiva (uma pessoa,
  // uma vaga): quem ocupa a vaga antiga fica nela. Grava as vagas e devolve [{cobre, ausente, fica}].
  function vagasCobertasPorDonos(fase,dados,vagas,substituidos){
    const vagasFinais=vagasSemDonoRepetido(dados.times,fase.quadra,vagas);
    const definitivas=[];
    substituidos.forEach(s=>{
      const chave=Object.keys(vagas).find(c=>chavePessoa(vagas[c])===chavePessoa(s.reserva));
      if(chave===undefined||Object.prototype.hasOwnProperty.call(vagasFinais,chave)) return;
      const {id,posicao}=vagaDaChave(chave), fica=(dados.times[id]||[])[posicao];
      if(fica!==undefined&&chavePessoa(fica)!==chavePessoa(s.reserva)) definitivas.push({cobre:s.reserva,ausente:s.ausente,fica:fica});
    });
    gravarVagas(fase,vagasFinais);
    return definitivas;
  }

  // "Fabi entrou no lugar de Ana" ou, quando a troca virou definitiva, "Fabi cobre a vaga de Ana; Léo fica no lugar de Fabi"
  function textoDasCoberturas(resultado){
    const definitivas=resultado.definitivas||[];
    return resultado.substitutos.map(s=>{
      const d=definitivas.find(item=>chavePessoa(item.cobre)===chavePessoa(s.reserva));
      return d?d.cobre+' cobre a vaga de '+d.ausente+'; '+d.fica+' fica no lugar de '+d.cobre:s.reserva+' entrou no lugar de '+s.ausente;
    }).join('; ');
  }

  // frase acrescentada às mensagens que não listam as coberturas (ex.: "Sem reservas suficientes")
  function fraseDasDefinitivas(resultado){
    const definitivas=resultado.definitivas||[];
    return definitivas.length?' '+definitivas.map(d=>d.cobre+' cobre a vaga de '+d.ausente+'; '+d.fica+' fica no lugar de '+d.cobre).join('; ')+'.':'';
  }

  // ---------- substituir jogador (F-002) ----------
  // Dono da vaga: fase.vagasTemporarias guarda só as vagas em que quem ocupa NÃO é o dono,
  // no formato { "idDoTime:posição": dono }. Sem registro, o dono é quem ocupa a vaga.
  // fase.substituicoes lista as trocas da partida atual, em ordem: { entra, sai, definitiva }.
  // Os dois campos são apagados quando a partida termina (ou é cancelada), depois de devolver as vagas.
  const TEXTO_PARTIDA_MUDOU = 'A partida mudou. Abra a substituição de novo.';
  const TEXTO_INDISPONIVEL = 'Essa pessoa não está mais disponível para entrar.';
  const TEXTO_SEM_CANDIDATOS = 'Não há ninguém fora da quadra para entrar';
  const TEXTO_VALE_PARA = 'Só nesta partida: ao fim da partida a vaga volta para quem é do time. Definitiva: quem entra passa a ser do time.';
  const TIPOS_COM_TIMES_FIXOS = ['dupla-fixa','trio-fixo'];

  // dupla/trio fixo (com ou sem rodadas): quem entra pode vir de um time da fila (regra 14)
  function temTimesNaFila(){
    return TIPOS_COM_TIMES_FIXOS.includes(plano.configuracao?.tipo) && dadosDaFase().modo==='fila';
  }
  // dupla/trio fixo SEM rodadas: só aqui o painel pergunta "Vale para" (regra 15)
  function ehModoFixo(){
    return temTimesNaFila() && plano.fases.length===1;
  }

  const chaveDaVaga=(id,posicao)=>id+':'+posicao;
  const vagaDaChave=chave=>{ const [id,posicao]=chave.split(':').map(Number); return {id,posicao}; };
  const vagasDaFase=fase=>(fase&&fase.vagasTemporarias&&typeof fase.vagasTemporarias==='object')?fase.vagasTemporarias:{};

  function gravarVagas(fase,vagas){
    if(Object.keys(vagas).length) fase.vagasTemporarias=vagas;
    else delete fase.vagasTemporarias;
  }

  // posição da pessoa dentro dos times "ids": { id, posicao } ou null
  function vagaDe(nome,ids){
    const chave=chavePessoa(nome), times=dadosDaFase().times;
    for(const id of ids){
      const posicao=(times[id]||[]).findIndex(n=>chavePessoa(n)===chave);
      if(posicao>=0) return {id,posicao};
    }
    return null;
  }

  // quem está em quadra mais os donos das vagas temporárias dos times em quadra (voltam no fim da partida)
  function nomesReservadosParaAQuadra(fase){
    const times=dadosDaFase().times, vagas=vagasDaFase(fase);
    const nomes=(fase.quadra||[]).flatMap(id=>times[id]||[]);
    Object.keys(vagas).forEach(chave=>{ if((fase.quadra||[]).includes(vagaDaChave(chave).id)) nomes.push(vagas[chave]); });
    return new Set(nomes.map(chavePessoa));
  }

  // F-014, "uma pessoa, uma vaga": quem ocupa SEM registro uma vaga dos times em quadra (ou de um
  // time que tem registro) é dono dela e perde a vaga guardada, que fica com quem a ocupa. Repete,
  // porque quem herda a vaga pode ser dono de outra. Os times considerados são fixados no início
  // (quadra + times com registro): apagar um registro só aumenta quem fica, então o resultado não
  // depende da ordem das chaves. Os times da fila sem registro ficam de fora de propósito: nos modos
  // dinâmicos eles repetem as pessoas da quadra.
  // Mesma regra de slotsWithoutRepeatedOwner em app/s/[id]/page.jsx e lib/server/session-commands.js.
  function vagasSemDonoRepetido(times,quadra,vagas){
    const resultado={...vagas};
    const ids=new Set([...(quadra||[]),...Object.keys(resultado).map(chave=>vagaDaChave(chave).id)]);
    for(;;){
      const ficam=new Set();
      ids.forEach(id=>(times[id]||[]).forEach((nome,posicao)=>{
        if(!Object.prototype.hasOwnProperty.call(resultado,chaveDaVaga(id,posicao))) ficam.add(chavePessoa(nome));
      }));
      const chave=Object.keys(resultado).find(c=>ficam.has(chavePessoa(resultado[c])));
      if(chave===undefined) return resultado;
      delete resultado[chave];
    }
  }

  // Põe cada dono de volta na sua vaga, sem mexer na fase. Dono ausente não volta (quem ocupa fica),
  // e dono que já ocupa outra vaga em que fica também não (F-014).
  // Mesma regra de returnSlotsToOwners em app/s/[id]/page.jsx e lib/server/session-commands.js:
  // as três precisam continuar iguais.
  function aplicarDonosNasVagas(times,vagas,ausentes,quadra){
    const validas={};
    Object.keys(vagas).forEach(chave=>{
      const {id,posicao}=vagaDaChave(chave), dono=vagas[chave], time=times[id];
      if(!Array.isArray(time)||!(posicao>=0&&posicao<time.length)||typeof dono!=='string'||ausentes.has(chavePessoa(dono))) return;
      validas[chave]=dono;
    });
    const vagasFinais=vagasSemDonoRepetido(times,quadra,validas);
    Object.keys(vagasFinais).forEach(chave=>{
      const {id,posicao}=vagaDaChave(chave);
      times[id][posicao]=vagasFinais[chave];
    });
  }

  // fim (ou cancelamento) da partida: cada vaga volta para o dono; quem não é dono de nenhuma fica nas reservas
  function devolverVagasAosDonos(fase,dados){
    aplicarDonosNasVagas(dados.times,vagasDaFase(fase),new Set(estado.gestao.ausentes.map(chavePessoa)),fase.quadra);
    delete fase.vagasTemporarias;
    delete fase.substituicoes;
  }

  // apaga registros de times que saíram da quadra e da fila e os de quem voltou à própria vaga
  function limparVagasSemTime(fase){
    if(!fase?.vagasTemporarias) return;
    const ids=new Set([...(fase.quadra||[]),...(fase.fila||[]).map(item=>item.id)]);
    const vagas={...fase.vagasTemporarias}, times=dadosDaFase().times;
    Object.keys(vagas).forEach(chave=>{
      const {id,posicao}=vagaDaChave(chave), ocupante=(times[id]||[])[posicao];
      if(!ids.has(id)||ocupante===undefined||chavePessoa(ocupante)===chavePessoa(vagas[chave])) delete vagas[chave];
    });
    gravarVagas(fase,vagas);
  }

  // regra 21: o dono marcado como ausente perde a vaga; quem a ocupa passa a ser o dono
  function tornarDefinitivasAsVagasDe(fase,nome){
    if(!fase?.vagasTemporarias) return;
    const vagas={...fase.vagasTemporarias};
    Object.keys(vagas).forEach(chave=>{ if(chavePessoa(vagas[chave])===chavePessoa(nome)) delete vagas[chave]; });
    gravarVagas(fase,vagas);
  }

  // depois de ausência, reativação ou nova pessoa: se a quadra foi refeita, as trocas eram de outra partida
  function ajustarVagasAposParticipantes(chaveAntes){
    const fase=faseAtual();
    if(!fase) return;
    if(chaveDaPartidaAtual()!==chaveAntes){ delete fase.vagasTemporarias; delete fase.substituicoes; return; }
    limparVagasSemTime(fase);
  }

  // quem pode entrar: ativos fora da quadra, quem espera há mais tempo primeiro (mesma ordem das reservas do Modelo 2)
  function candidatosParaEntrar(){
    const fase=faseAtual(), times=dadosDaFase().times;
    const emQuadra=new Set(fase.quadra.flatMap(id=>times[id]||[]).map(chavePessoa));
    const idsDaFila=temTimesNaFila()?fase.fila.map(item=>item.id):[];
    return ativos().filter(p=>!emQuadra.has(chavePessoa(p.n)))
      .sort((a,b)=>{
        const sa=obterStats(a.n),sb=obterStats(b.n);
        return sb.espera-sa.espera||sa.partidas-sb.partidas||a.n.localeCompare(b.n,'pt-BR');
      })
      .map(p=>{
        const vaga=vagaDe(p.n,idsDaFila);
        return {nome:p.n,vaga:vaga,rotulo:vaga?rotulo(vaga.id):''};
      });
  }

  // null: sem partida em quadra. Senão { pode, frase }.
  function situacaoDaSubstituicao(){
    const fase=faseAtual();
    if(!fase||!Array.isArray(fase.quadra)||fase.quadra.length!==2) return null;
    if(dadosDaFase().modo==='jogo'&&fase.vencedor!==null&&fase.vencedor!==undefined) return null;
    if(fase.bloqueada||ativos().length<4) return {pode:false,frase:''};   // o aviso vermelho já explica
    if(!candidatosParaEntrar().length) return {pode:false,frase:TEXTO_SEM_CANDIDATOS};
    return {pode:true,frase:''};
  }

  // modo misto: aviso (sem bloquear) quando o time passa do limite de homens configurado (regra 12)
  function avisoDoMisto(nomes,id){
    const config=plano.configuracao||{}, cap=config.cap;
    if(!config.misto||!cap||!Number.isInteger(Number(cap.N))||nomes.length!==3) return '';
    const generos=new Map(normalizarParticipantes().map(p=>[chavePessoa(p.n),p.g]));
    const homens=nomes.filter(n=>generos.get(chavePessoa(n))==='M').length;
    const limite=Number(cap.N);
    if(cap.exact?homens===limite:homens<=limite) return '';
    return 'Atenção: '+rotulo(id)+' ficou com '+homens+(homens===1?' homem':' homens')+'; o limite configurado é '+(cap.exact?'exatamente ':'')+limite+'.';
  }

  // avisos do misto para a troca "entra no lugar de sai" (times = formação depois da troca)
  function avisosDaTroca(timeDaQuadra,idDaQuadra,timeDaFila,idDaFila){
    return [avisoDoMisto(timeDaQuadra,idDaQuadra),timeDaFila?avisoDoMisto(timeDaFila,idDaFila):''].filter(Boolean).join(' ');
  }

  // "Carla entrou no lugar de Ana. (só nesta partida)"
  function textoDaSubstituicao(item){
    let texto=item.entra+' entrou no lugar de '+item.sai+'.';
    if(item.definitiva===false) texto+=' (só nesta partida)';
    else if(item.definitiva===true) texto+=item.donoAusente?' (definitiva, porque '+item.donoAusente+' está ausente)':' (definitiva)';
    return texto;
  }

  function abrirPainelSubstituicao(){
    const situacao=situacaoDaSubstituicao();
    if(!situacao||!situacao.pode) return;
    painelSubstituicao={chave:chaveDaPartidaAtual(),sai:'',entra:'',valePara:''};
    avisoSubstituicao=null;
    renderizarQuadra();
  }

  // "Voltar": nada muda
  function fecharPainelSubstituicao(){
    painelSubstituicao=null;
    renderizarQuadra();
  }

  // escolhas do painel: só atualizam a memória e redesenham; não salvam nem enviam nada
  function escolherNaSubstituicao(acao,valor){
    if(!painelSubstituicao) return;
    if(acao==='substituir-sai') painelSubstituicao.sai=valor;
    else if(acao==='substituir-entra') painelSubstituicao.entra=valor;
    else if(acao==='substituir-vale') painelSubstituicao.valePara=valor;
    renderizarQuadra();
  }

  function painelCompleto(){
    const p=painelSubstituicao;
    return !!p&&!!p.sai&&!!p.entra&&chavePessoa(p.sai)!==chavePessoa(p.entra)
      &&(!ehModoFixo()||p.valePara==='partida'||p.valePara==='definitiva');
  }

  function recusarSubstituicao(texto){
    acaoCompartilhadaAtual='state.update';
    painelSubstituicao=null;
    renderizar();
    if(texto) alert(texto);
  }

  // "Confirmar substituição"
  function substituirJogador(){
    const painel=painelSubstituicao;
    if(!painel){acaoCompartilhadaAtual='state.update';return;}
    if(painel.chave!==chaveDaPartidaAtual()) return recusarSubstituicao(TEXTO_PARTIDA_MUDOU);
    const situacao=situacaoDaSubstituicao();
    if(!situacao) return recusarSubstituicao(TEXTO_PARTIDA_MUDOU);
    if(!situacao.pode) return recusarSubstituicao(situacao.frase||TEXTO_PARTIDA_MUDOU);
    if(!painelCompleto()){acaoCompartilhadaAtual='state.update';return;}
    const fase=faseAtual(), dados=dadosDaFase(), fixo=ehModoFixo();
    const C=vagaDe(painel.sai,fase.quadra);
    if(!C) return recusarSubstituicao(TEXTO_PARTIDA_MUDOU);
    const candidato=candidatosParaEntrar().find(c=>chavePessoa(c.nome)===chavePessoa(painel.entra));
    if(!candidato) return recusarSubstituicao(TEXTO_INDISPONIVEL);

    guardarParaDesfazer();
    const sai=dados.times[C.id][C.posicao], entra=candidato.nome, S=candidato.vaga;   // S: vaga num time da fila (regra 14)
    const chaveC=chaveDaVaga(C.id,C.posicao), chaveS=S?chaveDaVaga(S.id,S.posicao):null;
    const vagas={...vagasDaFase(fase)};
    const donoC=vagas[chaveC]??sai, donoS=S?(vagas[chaveS]??entra):null;

    // a troca em si: muda quem ocupa as vagas (placar, sequência e número do jogo não mudam)
    dados.times[C.id]=dados.times[C.id].slice(); dados.times[C.id][C.posicao]=entra;
    if(S){ dados.times[S.id]=dados.times[S.id].slice(); dados.times[S.id][S.posicao]=sai; }

    // dono das vagas (regras 16 a 20)
    const definitiva=fixo&&painel.valePara==='definitiva';
    if(!definitiva){
      vagas[chaveC]=donoC;                  // "só nesta partida" (e todos os modos sem a pergunta)
      if(S) vagas[chaveS]=donoS;
    }else{
      delete vagas[chaveC];                 // quem entrou vira dono da vaga
      if(S) vagas[chaveS]=chavePessoa(donoS)===chavePessoa(entra)?donoC:donoS;   // a vaga aberta na fila fica com o antigo dono
      // uma vaga por dono: vagasSemDonoRepetido (no fim) faz a troca antiga de quem entrou virar definitiva, em cascata
    }
    // dono ausente não recebe a vaga de volta: a troca vale como definitiva
    const ausentes=new Set(estado.gestao.ausentes.map(chavePessoa));
    let donoAusente='';
    Object.keys(vagas).forEach(chave=>{
      if(!ausentes.has(chavePessoa(vagas[chave]))) return;
      if(chave===chaveC) donoAusente=vagas[chave];
      delete vagas[chave];
    });
    // quem voltou à própria vaga não precisa de registro
    Object.keys(vagas).forEach(chave=>{
      const {id,posicao}=vagaDaChave(chave), ocupante=(dados.times[id]||[])[posicao];
      if(ocupante===undefined||chavePessoa(ocupante)===chavePessoa(vagas[chave])) delete vagas[chave];
    });
    gravarVagas(fase,vagasSemDonoRepetido(dados.times,fase.quadra,vagas));   // F-014: uma pessoa, uma vaga

    // quem sai conta como quem acabou de sair da quadra, sem somar jogo (regra 13).
    // F-028: no Modelo 2, a espera de quem está ausente fica congelada
    const saiAusente=estado.gestao.ausentes.some(n=>chavePessoa(n)===chavePessoa(sai));
    if(!(fase.modelo2&&saiAusente)) obterStats(sai).espera=0;
    if(fase.rotativoEstado&&fase.rotativoEstado.espera) fase.rotativoEstado.espera[chavePessoa(sai)]=0;

    const item={entra:entra,sai:sai,definitiva:fixo?(definitiva||!!donoAusente):null};
    if(fixo&&!definitiva&&donoAusente) item.donoAusente=donoAusente;
    fase.substituicoes=[...(Array.isArray(fase.substituicoes)?fase.substituicoes:[]),item];
    estado.gestao.mensagem=textoDaSubstituicao(item);
    painelSubstituicao=null;
    finalizarAcao();   // na sala, envia com actionType 'player.substitute'
  }

  // observação do histórico: " · Substituição: Lucas no lugar de Pedro; Carla no lugar de Lucas"
  function textoDasSubstituicoesDoJogo(jogo){
    const lista=Array.isArray(jogo.substituicoes)?jogo.substituicoes:[];
    return lista.length?' · Substituição: '+lista.map(s=>s.entra+' no lugar de '+s.sai).join('; '):'';
  }

  // lista {entra, sai} gravada na linha do histórico
  const substituicoesParaOHistorico=fase=>(Array.isArray(fase.substituicoes)?fase.substituicoes:[]).map(s=>({entra:s.entra,sai:s.sai}));

  function registrarAusencia(indice){
    const participante=normalizarParticipantes()[indice];if(!participante)return;
    guardarParaDesfazer();
    const nome=participante.n,key=chavePessoa(nome),fase=faseAtual(),dados=dadosDaFase();
    if(!estado.gestao.ausentes.some(n=>chavePessoa(n)===key)) estado.gestao.ausentes.push(nome);
    estado.gestao.novosAposJogo=(estado.gestao.novosAposJogo||[]).filter(n=>chavePessoa(n)!==key);
    const chaveAntes=chaveDaPartidaAtual();
    tornarDefinitivasAsVagasDe(fase,nome);   // regra 21: a vaga não volta para quem está ausente
    const resultado=substituirAusentesNaPartida(fase,dados);
    if(!resultado.refez) atualizarProgramacaoAposParticipantes();
    ajustarVagasAposParticipantes(chaveAntes);
    if(ativos().length<4){
      const plural=resultado.semReserva.length>1;
      estado.gestao.mensagem=resultado.semReserva.length
        ?'Sem reservas suficientes para substituir '+resultado.semReserva.join(', ')+'. '+(plural?'Essas pessoas permanecem apenas nesta partida e não contam':'A pessoa permanece apenas nesta partida e não conta')+' no histórico ou ranking. Não é possível montar partidas futuras com menos de quatro pessoas disponíveis.'+fraseDasDefinitivas(resultado)
        :'Não é possível montar partidas futuras com menos de quatro pessoas disponíveis.';
    }else if(resultado.refez){
      estado.gestao.mensagem='Não foi possível manter dois trios completos; a partida atual foi refeita em duplas.';
    }else if(resultado.semReserva.length){
      const plural=resultado.semReserva.length>1;
      estado.gestao.mensagem='Sem reservas suficientes para substituir '+resultado.semReserva.join(', ')+'. '+(plural?'Essas pessoas permanecem listadas apenas nesta partida; não contam':'A pessoa permanece listada apenas nesta partida; não conta')+' no histórico ou ranking e não entra nos próximos sorteios.'+fraseDasDefinitivas(resultado);
    }else if(resultado.substitutos.length){
      estado.gestao.mensagem='Ausência coberta: '+textoDasCoberturas(resultado)+'.';
    }else{
      estado.gestao.mensagem='Ausência registrada. Os próximos sorteios foram refeitos.';
    }
    finalizarAcao();
  }

  function reativarParticipante(indice){
    const participante=normalizarParticipantes()[indice];if(!participante)return;
    guardarParaDesfazer();
    estado.gestao.ausentes=estado.gestao.ausentes.filter(n=>chavePessoa(n)!==chavePessoa(participante.n));
    // F-028: no Modelo 2 a pessoa volta com a espera que tinha ao ser marcada ausente (congelada); nos outros modos zera
    if(!faseAtual()?.modelo2) obterStats(participante.n).espera=0;
    estado.gestao.mensagem='Participante reativado para os próximos sorteios.';
    const chaveAntes=chaveDaPartidaAtual();
    solicitarRetornoParaTrio();
    atualizarProgramacaoAposParticipantes();
    ajustarVagasAposParticipantes(chaveAntes);
    if(!estado.gestao.mensagem) estado.gestao.mensagem='Participante reativado para os próximos sorteios.';
    finalizarAcao();
  }

  function adicionarParticipante(){
    const campo=$('participantNameNew'), nome=(campo?.value||'').trim();
    if(!nome){alert('Informe o nome da pessoa.');campo?.focus();return;}
    if(normalizarParticipantes().some(p=>chavePessoa(p.n)===chavePessoa(nome))){alert('Essa pessoa já está na competição.');return;}
    const genero=$('participantGenderNew')?.value||'';
    if(!genero){alert('Selecione o gênero da pessoa (masculino ou feminino).');return;}
    const nivel=DuplasModelo2.nivelValido($('participantLevelNew')?.value);
    guardarParaDesfazer();
    plano.participantes.push({n:nome,g:genero});
    niveisDoPlano()[chavePessoa(nome)]=nivel;
    estado.gestao.stats[chavePessoa(nome)]={espera:0,partidas:0};
    (estado.gestao.novosAposJogo||(estado.gestao.novosAposJogo=[])).push(chavePessoa(nome));
    const chaveAntes=chaveDaPartidaAtual();
    solicitarRetornoParaTrio();
    const resultado=substituirAusentesNaPartida(faseAtual(),dadosDaFase());
    if(!resultado.refez) atualizarProgramacaoAposParticipantes();
    ajustarVagasAposParticipantes(chaveAntes);
    if(ativos().length<4){
      estado.gestao.mensagem=resultado.semReserva.length
        ?'Pessoa adicionada, mas ainda não há reservas suficientes para substituir '+resultado.semReserva.join(', ')+'. Não é possível montar partidas futuras com menos de quatro pessoas disponíveis.'+fraseDasDefinitivas(resultado)
        :'Não é possível montar partidas futuras com menos de quatro pessoas disponíveis.';
    }else if(resultado.refez){
      estado.gestao.mensagem='Pessoa adicionada. Não foi possível manter dois trios; a partida foi refeita em duplas.';
    }else if(resultado.semReserva.length){
      const plural=resultado.semReserva.length>1;
      estado.gestao.mensagem='Pessoa adicionada. '+(plural?'Essas pessoas permanecem listadas':'A pessoa permanece listada')+' apenas nesta partida, sem contar no histórico ou ranking.'+fraseDasDefinitivas(resultado);
    }else{
      estado.gestao.mensagem='Pessoa adicionada. '+(resultado.substitutos.length
        ?textoDasCoberturas(resultado)+'.'
        :'Ela entra nos sorteios futuros, após o jogo atual.');
    }
    if(campo)campo.value='';
    finalizarAcao();
  }

  function adicionarTrioAoPlano(fase,pessoas){
    const id=dadosDaFase().times.length;
    dadosDaFase().times.push(pessoas.map(p=>p.n));
    fase.sequencia[id]=1;
    return id;
  }

  function colocarDoisNovosEmQuadra(fase) {
    if(faseMontaPorPessoa(fase)){
      const novos=retirarDoisCompativeis(fase);
      if(novos){ fase.quadra=novos; novos.forEach(id=>{fase.sequencia[id]=1;}); return; }
      // F-010: sem par sem pessoa em comum, não monta partida com a mesma pessoa dos dois lados.
      fase.bloqueada=true;
      estado.gestao.mensagem='Resultado registrado. '+TEXTO_SEM_OUTROS_TIMES+'.';
      return;
    }
    const primeiro = retirarProximoDaFila(fase);
    const segundo = retirarProximoDaFila(fase);
    fase.quadra = [primeiro, segundo];
    fase.sequencia[primeiro] = 1;
    fase.sequencia[segundo] = 1;
  }

  function atualizarFilaDepoisDoJogo(fase, idVencedor, idPerdedor) {
    if(fase.modelo2){atualizarFilaModelo2DepoisDoJogo(fase,idVencedor);return;}
    const rotativo=dadosDaFase().rotativo;
    if(rotativo && rotativo.modo==='reservas'){
      const deveFicar=vencedorPermanece() && fase.sequencia[idVencedor] < JOGOS_SEGUIDOS_MAXIMO;
      if(deveFicar){
        const pessoasVencedoras=dadosDaFase().times[idVencedor];
        const desafiante=escolherEquipesAoVivo(fase,1,pessoasVencedoras,3);
        if(desafiante && desafiante.equipes[0].length===3){
          const idNovo=adicionarTrioAoPlano(fase,desafiante.equipes[0]);
          fase.sequencia[idVencedor]+=1;
          fase.quadra=[idVencedor,idNovo];
          return;
        }
      }
      const novos=escolherEquipesAoVivo(fase,2,[]);
      if(!novos || novos.equipes.length!==2) throw new Error('Não foi possível formar dois trios com os jogadores disponíveis.');
      fase.quadra=novos.equipes.map(time=>adicionarTrioAoPlano(fase,time));
      return;
    }

    if(faseMontaPorPessoa(fase)){
      fase.fila.push({id:idPerdedor,jogou:true});
      const maximo=vencedorPermanece()?JOGOS_SEGUIDOS_MAXIMO:1;
      if(fase.sequencia[idVencedor]>=maximo){
        fase.fila.push({id:idVencedor,jogou:true});
        colocarDoisNovosEmQuadra(fase);
      }else{
        const desafiante=retirarProximoCompativel(fase,idVencedor);
        if(desafiante===null){
          fase.fila.push({id:idVencedor,jogou:true});
          colocarDoisNovosEmQuadra(fase);
        }else{
          fase.sequencia[idVencedor]+=1;
          fase.sequencia[desafiante]=1;
          fase.quadra=[idVencedor,desafiante];
        }
      }
      return;
    }

    fase.fila.push({ id: idPerdedor, jogou: true });            // quem perde vai para o fim

    // opção desmarcada: o vencedor sai logo, atrás de quem perdeu, e entram os 2 próximos
    const maximo=vencedorPermanece() ? JOGOS_SEGUIDOS_MAXIMO : 1;
    if (fase.sequencia[idVencedor] >= maximo) {
      // o vencedor já usou a partida adicional: também sai, atrás de quem perdeu
      fase.fila.push({ id: idVencedor, jogou: true });
      colocarDoisNovosEmQuadra(fase);
    } else if(rotativo){
      const desafiante=retirarProximoCompativel(fase,idVencedor);
      if(desafiante===null){
        fase.fila.push({id:idVencedor,jogou:true});
        colocarDoisNovosEmQuadra(fase);
      }else{
        fase.sequencia[idVencedor]+=1;
        fase.sequencia[desafiante]=1;
        fase.quadra=[idVencedor,desafiante];
      }
    }else {
      // o vencedor fica e enfrenta o próximo da fila
      const desafiante = retirarProximoDaFila(fase);
      fase.sequencia[idVencedor] += 1;
      fase.sequencia[desafiante] = 1;
      fase.quadra = [idVencedor, desafiante];
    }
  }

  // ---------- ações do usuário ----------
  // F-003: modo, rodadas e formato da partida, lidos antes de qualquer troca de formato.
  // Mesma regra de recordDetails em app/s/[id]/page.jsx e em lib/server/session-commands.js.
  function dadosDoRegistro() {
    const tipo = plano.configuracao?.tipo ?? null;
    return {
      phaseIndex: estado.faseAtual,
      modo: tipo,
      comRodadas: plano.fases.length > 1 || tipo === 'dupla-rodadas',
      formato: plano.tamanho ?? null
    };
  }

  const ehPontuacao = valor => Number.isInteger(valor) && valor >= 0;

  // F-003: placar, hora e duração da partida encerrada. scoreA/scoreB são os pontos de quadra[0]/quadra[1];
  // só ficam gravados se o vencedor tiver mais pontos (senão, "placar não registrado" = null).
  // Mesmos campos de finishLocalMatch (app/s/[id]/page.jsx) e de finishMatch (lib/server/session-commands.js).
  function placarDoRegistro(fase, idVencedor, placar) {
    const ladoVencedor = idVencedor === fase.quadra[0] ? 1 : 2;
    const a = Number(placar?.a), b = Number(placar?.b);
    const pontosValidos = ehPontuacao(a) && ehPontuacao(b);
    const vencedorNaFrente = pontosValidos && (ladoVencedor === 1 ? a > b : b > a);
    const segundos = Number(placar?.segundos);
    const encerradoEm = typeof placar?.encerradoEm === 'string' && Number.isFinite(Date.parse(placar.encerradoEm))
      ? placar.encerradoEm
      : new Date().toISOString();
    return {
      scoreA: vencedorNaFrente ? a : null,
      scoreB: vencedorNaFrente ? b : null,
      winnerSide: ladoVencedor,
      encerradoEm: encerradoEm,
      duracao: ehPontuacao(segundos) ? segundos : 0
    };
  }

  // placarInformado (F-003): o placar enviado pela tela do placar no pedido de encerramento;
  // sem ele (botão "Venceu" ou pedido antigo), vale o placar da partida atual.
  function registrarVitoria(idVencedor, placarInformado) {
    guardarParaDesfazer();
    const fase = faseAtual();
    const dados = dadosDaFase();
    const idPerdedor = (idVencedor === fase.quadra[0]) ? fase.quadra[1] : fase.quadra[0];
    const registro = { ...placarDoRegistro(fase, idVencedor, placarInformado || placarDaPartidaAtual()), ...dadosDoRegistro() };
    const ausentesNaPartida=new Set(estado.gestao.ausentes.map(chavePessoa));
    const vencedoresPresentes=(dados.times[idVencedor]||[]).filter(nome=>!ausentesNaPartida.has(chavePessoa(nome)));
    const perdedoresPresentes=(dados.times[idPerdedor]||[]).filter(nome=>!ausentesNaPartida.has(chavePessoa(nome)));
    const textoTime=nomes=>nomes.length?nomes.join(' + '):'sem participantes presentes';

    fase.jogos += 1;
    const linha = {
      titulo: dados.titulo,
      numero: fase.jogos,
      vencedor: textoTime(vencedoresPresentes),        // ausentes mantidos como referência visual não contam no histórico
      perdedor: textoTime(perdedoresPresentes),
      vencedores: vencedoresPresentes,                 // usados pelo ranking (formação que terminou a partida)
      perdedores: perdedoresPresentes,
      ...registro
    };
    const substituicoes = substituicoesParaOHistorico(fase);
    if (substituicoes.length) linha.substituicoes = substituicoes;
    estado.historico.push(linha);
    // F-003: na sala, a partida seguinte começa com o placar e o cronômetro zerados (como no cancelamento).
    // No aparelho, o placar zera sozinho: a chave da partida muda porque o número do jogo subiu.
    if (modoSalaCompartilhada) {
      estado.placar = { ...(estado.placar || {}), a: 0, b: 0, seconds: 0, running: false, startedAt: null };
    }

    atualizarEspera(fase);
    estado.gestao.novosAposJogo=[];
    // F-002: as vagas voltam aos donos antes de o time seguir para o próximo passo da fila
    devolverVagasAosDonos(fase, dados);

    if(ativos().length<4){
      fase.bloqueada=true;fase.fila=[];
      delete fase.mudancaFormatoPendente;
      estado.gestao.mensagem='Resultado registrado. Não é possível montar novas partidas com menos de quatro pessoas disponíveis.';
      finalizarAcao();return;
    }
    estado.gestao.mensagem='';

    if(fase.mudancaFormatoPendente&&dados.modo==='fila'){
      if(fase.modelo2&&typeof fase.mudancaFormatoPendente==='object'){
        marcarFormacoesAtuaisUsadasModelo2(fase);
        aplicarTrocaFormatoModelo2(fase);
      }
      reconstruirFila(fase,true);
      delete fase.mudancaFormatoPendente;
    } else if (dados.modo === 'jogo') {
      fase.vencedor = idVencedor;
      if(fase.mudancaFormatoPendente){
        // Ao voltar a trios, a partida atual termina em duplas e o próximo jogo é refeito.
        estado.faseAtual=Math.min(estado.faseAtual+1,plano.fases.length-1);
      }else if (estado.faseAtual < plano.fases.length - 1) estado.faseAtual += 1;
    } else {
      atualizarFilaDepoisDoJogo(fase, idVencedor, idPerdedor);
      if(fase.mudancaFormatoPendente) concluirRetornoParaTrio();
    }
    finalizarAcao();
  }

  // ---------- cancelar partida (só com placar 0 x 0) ----------
  const CHAVE_PLACAR = 'placar-volei-state-v1';
  const TEXTO_SEM_OUTROS_TIMES = 'Não há outros times para entrar na quadra';
  const TEXTO_SO_ZERO_A_ZERO = 'Só é possível cancelar com o placar 0 x 0';

  // Mesma fórmula do readActiveMatch em public/app.js: as duas precisam continuar iguais.
  function chaveDaPartidaAtual() {
    const fase = faseAtual();
    return JSON.stringify([plano.id || '', estado.faseAtual, fase.jogos || 0, fase.revisaoJogo || 0, fase.quadra]);
  }

  // Placar da partida em quadra. Na sala, o placar da sala; no aparelho, o salvo pela tela do placar
  // (se foi salvo para outra partida ou nunca foi aberto, conta como 0 x 0).
  function placarDaPartidaAtual() {
    if (modoSalaCompartilhada) {
      const placar = estado.placar || {};
      return { a: Number(placar.a) || 0, b: Number(placar.b) || 0, segundos: segundosDoPlacarDaSala(placar) };
    }
    try {
      // localStorage primeiro: é gravado na hora pela outra aba, mesmo com a confirmação aberta
      let bruto = null;
      try { bruto = localStorage.getItem(CHAVE_PLACAR); } catch (erro) {}
      if (bruto === null) bruto = ArmazenamentoLocal.getItem(CHAVE_PLACAR);
      const salvo = JSON.parse(bruto || 'null');
      if (!salvo || salvo.matchKey !== chaveDaPartidaAtual()) return { a: 0, b: 0, segundos: 0 };
      return { a: Number(salvo.a) || 0, b: Number(salvo.b) || 0, segundos: Number(salvo.seconds) || 0 };
    } catch (erro) {
      return { a: 0, b: 0, segundos: 0 };
    }
  }

  // cronômetro da sala (mesma conta de elapsedSeconds em app/s/[id]/page.jsx)
  function segundosDoPlacarDaSala(placar) {
    const base = Number.isInteger(placar.seconds) && placar.seconds >= 0 ? placar.seconds : 0;
    const inicio = placar.running && placar.startedAt ? Date.parse(placar.startedAt) : NaN;
    return Number.isFinite(inicio) ? base + Math.max(0, Math.floor((Date.now() - inicio) / 1000)) : base;
  }

  // tamanho do formato que o Modelo 2 vai adotar na próxima partida (null sem troca pendente)
  function tamanhoPendenteModelo2(fase) {
    if (modoSalaCompartilhada) {
      const pendente = estado.gestao?.mudancaFormatoPendente;
      return pendente === 'trios' ? 3 : pendente === 'duplas' ? 2 : null;
    }
    const pendente = fase.mudancaFormatoPendente;
    return pendente && typeof pendente === 'object' ? pendente.tamanho : null;
  }

  // verificação rápida (roda a cada desenho): há gente ou times para montar outra partida?
  function haOutraPartidaPossivel(fase) {
    const pessoas = ativos();
    const emQuadra = new Set(fase.quadra.flatMap(id => dadosDaFase().times[id] || []).map(chavePessoa));
    const alguemFora = pessoas.some(p => !emQuadra.has(chavePessoa(p.n)));
    if (fase.modelo2) {
      const tamanho = tamanhoPendenteModelo2(fase) || fase.modelo2.tamanho;
      return pessoas.length >= tamanho * 2 && (fase.fila.length > 0 || alguemFora);
    }
    if (dadosDaFase().rotativo?.modo === 'reservas') return pessoas.length >= 6 && alguemFora;
    if (fase.mudancaFormatoPendente === true) return pessoas.length >= 4 && alguemFora;   // volta para trios (Modelo 1)
    return fase.fila.length >= 1;
  }

  // null: o botão não aparece (modo com rodadas). Senão { pode, frase }.
  function situacaoDoCancelamento() {
    const fase = faseAtual();
    if (!fase || dadosDaFase().modo !== 'fila') return null;
    if (fase.bloqueada || ativos().length < 4) return { pode: false, frase: '' };   // o aviso vermelho já explica
    const placar = placarDaPartidaAtual();
    if (placar.a !== 0 || placar.b !== 0) return { pode: false, frase: TEXTO_SO_ZERO_A_ZERO };
    if (!haOutraPartidaPossivel(fase)) return { pode: false, frase: TEXTO_SEM_OUTROS_TIMES };
    return { pode: true, frase: '' };
  }

  // Monta a partida que entra no lugar da cancelada. Devolve false se não conseguir.
  function montarPartidaNoLugarDaCancelada(fase, cancelados) {
    const dados = dadosDaFase();

    // na sala, a troca de formato pendente fica em gestao; aqui vira o formato usado pelo aparelho
    const pendenteSala = modoSalaCompartilhada && fase.modelo2 ? estado.gestao?.mudancaFormatoPendente : null;
    if (pendenteSala) {
      const tamanho = pendenteSala === 'trios' ? 3 : 2;
      fase.mudancaFormatoPendente = { tamanho, tipo: tamanho === 3 ? 'trio-rotativo-modelo2' : 'dupla-dinamica-modelo2', unit: tamanho === 3 ? 'Trio' : 'Dupla' };
      estado.gestao.mudancaFormatoPendente = null;
    }

    // troca de formato pendente: a partida cancelada não aconteceu, então a próxima já sai no formato novo
    if (fase.mudancaFormatoPendente) {
      if (fase.modelo2 && typeof fase.mudancaFormatoPendente === 'object') {
        marcarFormacoesAtuaisUsadasModelo2(fase);
        aplicarTrocaFormatoModelo2(fase);
        if (modoSalaCompartilhada && plano.configuracao) plano.configuracao.tamanho = plano.tamanho;   // igual à tela da sala
      }
      reconstruirFila(fase, true);
      delete fase.mudancaFormatoPendente;
      return !fase.bloqueada;
    }

    // Modelo 2: os dois times saem, como se o vencedor não permanecesse
    if (fase.modelo2) {
      atualizarFilaModelo2DepoisDoJogo(fase, cancelados[0], { cancelada: true });
      return !fase.bloqueada;
    }

    // trio rotativo com reservas: dois trios novos, montados na hora
    if (dados.rotativo && dados.rotativo.modo === 'reservas') {
      const novos = escolherEquipesAoVivo(fase, 2, []);
      if (!novos || novos.equipes.length !== 2) return false;
      fase.quadra = novos.equipes.map(time => adicionarTrioAoPlano(fase, time));
      return true;
    }

    // fixos e Modelo 1: os próximos saem da fila ANTES de os cancelados entrarem no fim dela,
    // senão a regra "primeiro que ainda não jogou" poderia devolver os mesmos dois à quadra
    // times montados por pessoa (dupla dinâmica, trio rotativo): o mesmo nome não pode estar nos dois lados.
    // O plano também é consultado porque o andamento recém-criado ainda não tem "dinamico".
    const dinamico = !!(fase.dinamico || dados.dinamico);
    if (fase.fila.length >= 2) {
      const compativeis = dinamico ? retirarDoisCompativeis(fase) : null;
      if (compativeis) {
        fase.quadra = compativeis;
        compativeis.forEach(id => { fase.sequencia[id] = 1; });
      } else colocarDoisNovosEmQuadra(fase);
      cancelados.forEach(id => fase.fila.push({ id: id, jogou: false }));
      return true;
    }
    const primeiro = retirarProximoDaFila(fase);
    cancelados.forEach(id => fase.fila.push({ id: id, jogou: false }));
    const segundo = dinamico ? retirarProximoCompativel(fase, primeiro) : retirarProximoDaFila(fase);
    if (segundo === null || segundo === undefined) return false;
    fase.quadra = [primeiro, segundo];
    fase.sequencia[primeiro] = 1;
    fase.sequencia[segundo] = 1;
    return true;
  }

  // a nova partida é válida e diferente da cancelada?
  function novaPartidaValida(fase, assinaturasCanceladas) {
    const times = dadosDaFase().times;
    const quadra = fase.quadra;
    if (fase.bloqueada || !Array.isArray(quadra) || quadra.length !== 2 || quadra[0] === quadra[1]) return false;
    if (!quadra.every(id => Number.isInteger(id) && Array.isArray(times[id]))) return false;
    if (compartilhaJogador(fase, quadra[0], quadra[1])) return false;
    const novas = quadra.map(id => assinaturaEquipe(times[id])).sort();
    return novas.join('#') !== assinaturasCanceladas.slice().sort().join('#');
  }

  function cancelarPartida() {
    const situacao = situacaoDoCancelamento();
    if (!situacao || !situacao.pode) {
      acaoCompartilhadaAtual = 'state.update';
      if (situacao && situacao.frase) alert(situacao.frase);
      return;
    }
    const fase = faseAtual();
    const dados = dadosDaFase();
    const nomesDoTime = id => (dados.times[id] || []).join(' + ');
    const pergunta = 'Cancelar a partida ' + nomesDoTime(fase.quadra[0]) + ' x ' + nomesDoTime(fase.quadra[1])
      + '? Os dois times voltam para o fim da fila. A partida fica no histórico como CANCELADA e não conta no ranking.';
    if (!confirm(pergunta)) { acaoCompartilhadaAtual = 'state.update'; return; }

    // alguém pode ter marcado ponto (em outra aba) enquanto a confirmação estava aberta
    const placar = placarDaPartidaAtual();
    if (placar.a !== 0 || placar.b !== 0) {
      acaoCompartilhadaAtual = 'state.update';
      alert('Um ponto foi marcado. Só é possível cancelar com o placar 0 x 0.');
      renderizar();
      return;
    }

    const copiaAntes = JSON.stringify({ plano: plano, estado: estado });   // para voltar sem efeito colateral
    const linhasAntes = linhasDoSorteio;
    guardarParaDesfazer();

    const cancelados = fase.quadra.slice();
    const ausentes = new Set(estado.gestao.ausentes.map(chavePessoa));
    const presentes = id => (dados.times[id] || []).filter(nome => !ausentes.has(chavePessoa(nome)));
    const pessoasEmQuadra = cancelados.flatMap(presentes);

    // a partida ocupa um número de jogo e fica no histórico sem vencedor
    fase.jogos += 1;
    const linha = {
      titulo: dados.titulo,
      numero: fase.jogos,
      cancelada: true,
      teams: [presentes(cancelados[0]), presentes(cancelados[1])],
      vencedor: '', perdedor: '', vencedores: [], perdedores: [],
      // F-003: hora do cancelamento, modo, formato e fase (sem placar e sem duração)
      encerradoEm: new Date().toISOString(),
      ...dadosDoRegistro()
    };
    const substituicoes = substituicoesParaOHistorico(fase);
    if (substituicoes.length) linha.substituicoes = substituicoes;
    estado.historico.push(linha);
    estado.gestao.mensagem = '';

    // F-002: as vagas voltam aos donos antes de os times irem para a fila. A rede de segurança
    // compara com os times que de fato voltam à fila (depois da devolução).
    devolverVagasAosDonos(fase, dados);
    const assinaturasCanceladas = cancelados.map(id => assinaturaEquipe(dados.times[id] || []));
    const chavesCanceladas = new Set();
    const pessoasCanceladas = [...pessoasEmQuadra, ...cancelados.flatMap(presentes)]
      .filter(nome => !chavesCanceladas.has(chavePessoa(nome)) && chavesCanceladas.add(chavePessoa(nome)));

    // quem estava em quadra conta como quem acabou de sair (sem somar jogo). Durante a escolha
    // fica com espera -1 para não ser escolhido de novo antes de quem estava fora; depois volta a 0.
    pessoasCanceladas.forEach(nome => { obterStats(nome).espera = -1; });
    const montou = montarPartidaNoLugarDaCancelada(fase, cancelados);
    pessoasCanceladas.forEach(nome => { obterStats(nome).espera = 0; });
    const faseNova = faseAtual();
    if (faseNova.rotativoEstado && faseNova.rotativoEstado.espera) {
      pessoasCanceladas.forEach(nome => { faseNova.rotativoEstado.espera[chavePessoa(nome)] = 0; });
    }

    // rede de segurança: sem partida nova diferente da cancelada, nada muda
    if (!montou || !novaPartidaValida(faseNova, assinaturasCanceladas)) {
      const restaurado = JSON.parse(copiaAntes);
      plano = restaurado.plano;
      estado = restaurado.estado;
      if (linhasDoSorteio !== linhasAntes) {
        linhasDoSorteio = linhasAntes;
        window.dispatchEvent(new CustomEvent('fila-sorteio-atualizado', { detail: { linhas: linhasAntes } }));
      }
      acaoCompartilhadaAtual = 'state.update';
      renderizar();
      alert(TEXTO_SEM_OUTROS_TIMES);
      return;
    }

    if (modoSalaCompartilhada) {
      estado.placar = { ...(estado.placar || {}), a: 0, b: 0, seconds: 0, running: false, startedAt: null };
    }
    // no aparelho, o placar zera sozinho: a chave da partida muda porque o número do jogo subiu
    finalizarAcao();
  }

  function processarPedidoDeEncerramento(pedido) {
    if (!pedido || !estado || !plano || !faseAtual()) return false;
    const fase = faseAtual();
    const correspondeAoJogo = plano.id === pedido.planoId
      && estado.faseAtual === pedido.faseAtual
      && (fase.jogos || 0) === pedido.jogos
      && JSON.stringify(fase.quadra) === JSON.stringify(pedido.quadra);
    if (!correspondeAoJogo || !fase.quadra.includes(pedido.idVencedor)) {
      console.warn('Pedido de encerramento não corresponde à partida atual:', pedido, { planoId: plano.id, faseAtual: estado.faseAtual, jogos: fase.jogos, quadra: fase.quadra });
      return false;
    }
    registrarVitoria(pedido.idVencedor, pedido.placar && typeof pedido.placar === 'object' ? pedido.placar : null);
    try {
      if (JSON.parse(ArmazenamentoLocal.getItem(CHAVE_PEDIDO_PLACAR) || 'null')?.id === pedido.id) {
        ArmazenamentoLocal.removeItem(CHAVE_PEDIDO_PLACAR);
      }
    } catch (erro) {}
    return true;
  }

  function processarPedidoPendente() {
    try {
      if ((!estado || !plano) && !carregar()) return false;
      const pedido = JSON.parse(ArmazenamentoLocal.getItem(CHAVE_PEDIDO_PLACAR) || 'null');
      return processarPedidoDeEncerramento(pedido);
    } catch (erro) {
      console.error('Falha ao registrar o vencedor:', erro);
      return false;
    }
  }
  function alternarJaJogou(id) {
    guardarParaDesfazer();
    const item = faseAtual().fila.find(i => i.id === id);
    if (item) item.jogou = !item.jogou;
    finalizarAcao();
  }

  function pularParaOFim(id) {
    guardarParaDesfazer();
    const fila = faseAtual().fila;
    const posicao = fila.findIndex(i => i.id === id);
    if (posicao >= 0) {
      const item = fila.splice(posicao, 1)[0];
      item.jogou = false;
      fila.push(item);
    }
    finalizarAcao();
  }

  function mudarRodada(passo) {
    const nova = estado.faseAtual + passo;
    if (nova < 0 || nova >= plano.fases.length) return;
    estado.faseAtual = nova;
    finalizarAcao();
  }

  // ---------- ranking ----------
  function calcularRanking() {
    const tabela = {};
    function contar(nomes, venceu) {
      nomes.forEach(nome => {
        if (!tabela[nome]) tabela[nome] = { nome: nome, vitorias: 0, jogos: 0 };
        tabela[nome].jogos += 1;
        if (venceu) tabela[nome].vitorias += 1;
      });
    }
    estado.historico.forEach(jogo => {
      if (jogo.cancelada) return;   // partida cancelada não conta no ranking
      contar(jogo.vencedores || [], true);
      contar(jogo.perdedores || [], false);
    });
    return Object.keys(tabela).map(nome => tabela[nome]).sort((a, b) =>
      b.vitorias - a.vitorias || a.jogos - b.jogos || a.nome.localeCompare(b.nome, 'pt-BR'));
  }
    // texto de uma linha do ranking (usado na tela, no copiar e no PDF)
  function textoDaLinhaDoRanking(jogador, posicao) {
    const sufixo = jogador.vitorias === 1 ? ' vitória' : ' vitórias';
    return (posicao + 1) + '. ' + jogador.nome + ' - ' + jogador.vitorias + sufixo + ' em ' + jogador.jogos + ' jogo(s)';
  }

  // ---------- top 5 times (F-004) ----------
  // Um "time" é o conjunto de pessoas de um lado ao fim da partida; a chave é assinaturaEquipe
  // (ignora ordem e maiúsculas). Ordem: mais vitórias, menos jogos, maior saldo. Empatados em tudo
  // dividem a posição (1, 2, 2, 4) e entram todos os times com posição 5 ou menor.
  function calcularTopTimes(historico) {
    const tabela = {};
    function somar(nomes, venceu, saldo) {
      if (!Array.isArray(nomes) || nomes.length === 0) return;   // lado sem ninguém presente não conta
      const chave = assinaturaEquipe(nomes);
      if (!tabela[chave]) {
        const nome = nomes.map(String).sort((a, b) => a.localeCompare(b, 'pt-BR')).join(' + ');
        tabela[chave] = { nome: nome, vitorias: 0, jogos: 0, saldo: 0 };
      }
      tabela[chave].jogos += 1;
      if (venceu) tabela[chave].vitorias += 1;
      tabela[chave].saldo += saldo;
    }
    (historico || []).forEach(jogo => {
      if (!jogo || jogo.cancelada === true) return;   // partida cancelada não conta
      const pontos = pontosDoJogo(jogo);               // sem placar: saldo 0
      const saldoVencedor = pontos ? pontos.vencedor - pontos.perdedor : 0;
      somar(jogo.vencedores, true, saldoVencedor);
      somar(jogo.perdedores, false, -saldoVencedor);
    });

    const ordenados = Object.keys(tabela).map(chave => tabela[chave])
      .filter(time => time.vitorias >= 1)
      .sort((a, b) => b.vitorias - a.vitorias || a.jogos - b.jogos || b.saldo - a.saldo || a.nome.localeCompare(b.nome, 'pt-BR'));

    // numeração esportiva calculada antes do corte (nunca slice(0, 5), para não cortar empatados)
    ordenados.forEach((time, indice) => {
      const anterior = ordenados[indice - 1];
      const empatado = anterior && anterior.vitorias === time.vitorias && anterior.jogos === time.jogos && anterior.saldo === time.saldo;
      time.posicao = empatado ? anterior.posicao : indice + 1;
    });
    return ordenados.filter(time => time.posicao <= 5);
  }

  // "1. Ana + Bia - 4 vitórias em 5 jogo(s) · saldo +12" (usado no cartão e no resumo do visualizador)
  function textoDaLinhaDoTopTimes(time) {
    const sufixo = time.vitorias === 1 ? ' vitória' : ' vitórias';
    const saldo = time.saldo > 0 ? '+' + time.saldo : String(time.saldo);
    return time.posicao + '. ' + time.nome + ' - ' + time.vitorias + sufixo + ' em ' + time.jogos + ' jogo(s) · saldo ' + saldo;
  }

  // ranking completo em texto, com os filtros do sorteio e a assinatura do app
  function textoDoRanking() {
    const filtros = linhasDoSorteio.find(linha => linha[0] === 'm' && linha[1].indexOf('Filtros') === 0);
    const linhas = ['Ranking de vitórias'];
    if (filtros) linhas.push(filtros[1]);
    linhas.push('');
    calcularRanking().forEach((jogador, posicao) => linhas.push(textoDaLinhaDoRanking(jogador, posicao)));
    linhas.push('', 'Gerado pelo app BolleyVall Placar em ' + new Date().toLocaleString('pt-BR'));
    return linhas.join('\n');
  }

  function copiarPeloMetodoAntigo(texto, aoCopiar) {
    const campo = document.createElement('textarea');
    campo.value = texto;
    document.body.appendChild(campo);
    campo.select();
    document.execCommand('copy');
    campo.remove();
    aoCopiar();
  }

  function copiarRanking(botao) {
    const texto = textoDoRanking();
    const mostrarConfirmacao = () => {
      const original = botao.textContent;
      botao.textContent = 'Copiado!';
      setTimeout(() => { botao.textContent = original; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(mostrarConfirmacao, () => copiarPeloMetodoAntigo(texto, mostrarConfirmacao));
    } else {
      copiarPeloMetodoAntigo(texto, mostrarConfirmacao);
    }
  }

  function gerarPdfDoRanking() {
    if (!window.jspdf) {
      alert('Não foi possível carregar a biblioteca de PDF. Verifique a conexão e tente de novo.');
      return;
    }
    const documento = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    const linhas = textoDoRanking().split('\n');
    let y = 20;

    linhas.forEach((linha, indice) => {
      const ehTitulo = indice === 0;
      const ehRodape = indice === linhas.length - 1;
      const ehFiltro = linha.indexOf('Filtros') === 0;
      if (!linha) { y += 5; return; }

      documento.setFont('helvetica', ehTitulo ? 'bold' : ehRodape ? 'italic' : 'normal');
      documento.setFontSize(ehTitulo ? 18 : (ehRodape || ehFiltro) ? 9 : 11);
      documento.setTextColor((ehRodape || ehFiltro) ? 110 : 0);

      documento.splitTextToSize(linha, 174).forEach(parte => {
        if (y > 282) { documento.addPage(); y = 20; }
        documento.text(parte, 18, y);
        y += ehTitulo ? 10 : 6;
      });
    });
    documento.save('ranking-bolleyvall.pdf');
  }

  // ---------- desenho da tela ----------
  function criar(tag, classe, texto, atributos) {
    const elemento = document.createElement(tag);
    if (classe) elemento.className = classe;
    if (texto !== undefined) elemento.textContent = texto;
    if (atributos) {
      Object.keys(atributos).forEach(nome => elemento.setAttribute(nome, atributos[nome]));
    }
    return elemento;
  }

  function criarBotao(classe, texto, acao, id) {
    const botao = criar('button', classe, texto, { type: 'button', 'data-acao': acao });
    if (id !== undefined) botao.setAttribute('data-id', id);
    return botao;
  }

  function renderizar() {
    const raiz = $('tracker');
    if (!raiz) return;
    if (!estado) { raiz.hidden = true; return; }
    raiz.hidden = false;
    renderizarQuadra();
    renderizarFila();
    renderizarParticipantes();
    renderizarHistorico();
    renderizarPlacarDosJogos();
    renderizarRanking();
    renderizarTopTimes();
  }

  function linhaDoTimeEmQuadra(id, fase, dados) {
    const linha = criar('div', 'linha');
    const nome = criar('div', 'nome', descricao(id));

    if (timeIncompleto(id)) nome.appendChild(criar('div', 'etiqueta', 'INCOMPLETO'));

    const saiDepois=!vencedorPermanece() || fase.sequencia[id] >= JOGOS_SEGUIDOS_MAXIMO;
    if (dados.modo === 'fila' && saiDepois) {
      nome.appendChild(criar('div', 'etiqueta', 'SAI APÓS ESTE JOGO'));
    }
    
    linha.appendChild(nome);

    const jogoJaDecidido = dados.modo === 'jogo' && fase.vencedor !== null;
    if (!modoSalaCompartilhada && !jogoJaDecidido && !fase.bloqueada) {
      linha.appendChild(criarBotao('btn-venceu', 'Venceu', 'venceu', id));
    } else if (fase.vencedor === id) {
      linha.appendChild(criar('span', 'etiqueta destaque', 'VENCEU'));
    }
    return linha;
  }

  // "Só nesta partida: Carla no lugar de Ana", uma linha por vaga temporária do time (regra 37)
  function linhasSoNestaPartida(fase, id) {
    const vagas = vagasDaFase(fase), time = dadosDaFase().times[id] || [];
    return Object.keys(vagas)
      .map(chave => ({ ...vagaDaChave(chave), dono: vagas[chave] }))
      .filter(vaga => vaga.id === id && time[vaga.posicao] !== undefined)
      .sort((a, b) => a.posicao - b.posicao)
      .map(vaga => 'Só nesta partida: ' + time[vaga.posicao] + ' no lugar de ' + vaga.dono);
  }

  // mensagem da última troca, com o aviso do misto quando o time ficou fora do limite
  function textoDaUltimaTroca(fase, item) {
    const times = dadosDaFase().times;
    const naQuadra = vagaDe(item.entra, fase.quadra);
    const naFila = temTimesNaFila() ? vagaDe(item.sai, fase.fila.map(i => i.id)) : null;
    const aviso = naQuadra ? avisosDaTroca(times[naQuadra.id], naQuadra.id, naFila ? times[naFila.id] : null, naFila ? naFila.id : null) : '';
    return textoDaSubstituicao(item) + (aviso ? ' ' + aviso : '');
  }

  function criarSeletorDoPainel(rotuloDoCampo, acao, valorAtual, grupos) {
    const campo = criar('label', 'field');
    campo.appendChild(criar('span', '', rotuloDoCampo));
    const seletor = criar('select', '', undefined, { 'data-acao': acao });
    seletor.appendChild(criar('option', '', 'Escolha…', { value: '' }));
    grupos.forEach(grupo => {
      const destino = grupo.rotulo ? criar('optgroup', '', undefined, { label: grupo.rotulo }) : seletor;
      grupo.opcoes.forEach(opcao => {
        const elemento = criar('option', '', opcao.texto, { value: opcao.valor });
        if (valorAtual && chavePessoa(opcao.valor) === chavePessoa(valorAtual)) elemento.selected = true;
        destino.appendChild(elemento);
      });
      if (destino !== seletor) seletor.appendChild(destino);
    });
    campo.appendChild(seletor);
    return campo;
  }

  // painel aberto dentro do cartão da quadra (regra 35); o próprio painel é a confirmação
  function criarPainelSubstituicao(fase) {
    const painel = criar('div', 'painel-substituicao');
    const times = dadosDaFase().times;
    const escolha = painelSubstituicao;

    painel.appendChild(criarSeletorDoPainel('Quem sai', 'substituir-sai', escolha.sai,
      fase.quadra.map(id => ({ rotulo: rotulo(id), opcoes: (times[id] || []).map(nome => ({ valor: nome, texto: nome })) }))));

    const candidatos = candidatosParaEntrar();
    painel.appendChild(criarSeletorDoPainel('Quem entra', 'substituir-entra', escolha.entra,
      [{ rotulo: '', opcoes: candidatos.map(c => ({ valor: c.nome, texto: c.rotulo ? c.nome + ' (' + c.rotulo + ')' : c.nome })) }]));

    if (ehModoFixo()) {
      painel.appendChild(criar('div', 'small', 'Vale para'));
      const opcoes = criar('div', 'genero-radio', undefined, { role: 'radiogroup', 'aria-label': 'Vale para' });
      [['partida', 'Só nesta partida'], ['definitiva', 'Definitiva para o time']].forEach(([valor, texto]) => {
        const rotuloOpcao = criar('label');
        const radio = criar('input', '', undefined, { type: 'radio', name: 'substituirValePara', value: valor, 'data-acao': 'substituir-vale' });
        radio.checked = escolha.valePara === valor;
        rotuloOpcao.appendChild(radio);
        rotuloOpcao.appendChild(document.createTextNode(' ' + texto));
        opcoes.appendChild(rotuloOpcao);
      });
      painel.appendChild(opcoes);
      painel.appendChild(criar('div', 'small', TEXTO_VALE_PARA));
    }

    // aviso do misto, antes de confirmar (não bloqueia)
    const C = escolha.sai ? vagaDe(escolha.sai, fase.quadra) : null;
    const candidato = candidatos.find(c => chavePessoa(c.nome) === chavePessoa(escolha.entra || ''));
    if (C && candidato && chavePessoa(escolha.sai) !== chavePessoa(candidato.nome)) {
      const timeDaQuadra = times[C.id].slice(); timeDaQuadra[C.posicao] = candidato.nome;
      let timeDaFila = null;
      if (candidato.vaga) { timeDaFila = times[candidato.vaga.id].slice(); timeDaFila[candidato.vaga.posicao] = times[C.id][C.posicao]; }
      const aviso = avisosDaTroca(timeDaQuadra, C.id, timeDaFila, candidato.vaga ? candidato.vaga.id : null);
      if (aviso) painel.appendChild(criar('div', 'small', aviso));
    }

    const botoes = criar('div', 'grupo-botoes');
    const confirmar = criarBotao('btn-mini', 'Confirmar substituição', 'substituir-confirmar');
    if (!painelCompleto()) {
      confirmar.disabled = true;
      confirmar.removeAttribute('data-acao');   // a sala não o reativa
    }
    botoes.appendChild(confirmar);
    botoes.appendChild(criarBotao('btn-mini', 'Voltar', 'substituir-voltar'));
    painel.appendChild(botoes);
    return painel;
  }

  function renderizarQuadra() {
    const caixa = $('trackerQuadra');
    caixa.innerHTML = '';
    const fase = faseAtual();
    const dados = dadosDaFase();
    const totalDeFases = plano.fases.length;

    let titulo = 'Na quadra · ' + dados.titulo;
    if (totalDeFases > 1) titulo += ' (' + (estado.faseAtual + 1) + ' de ' + totalDeFases + ')';
    if (dados.modo === 'fila') titulo += ' · Jogo ' + (fase.jogos + 1);
    caixa.appendChild(criar('h2', '', titulo));

    caixa.appendChild(linhaDoTimeEmQuadra(fase.quadra[0], fase, dados));
    linhasSoNestaPartida(fase, fase.quadra[0]).forEach(texto => caixa.appendChild(criar('div', 'small', texto)));
    caixa.appendChild(criar('div', 'vs', 'vs.'));
    caixa.appendChild(linhaDoTimeEmQuadra(fase.quadra[1], fase, dados));
    linhasSoNestaPartida(fase, fase.quadra[1]).forEach(texto => caixa.appendChild(criar('div', 'small', texto)));

    const controles = criar('div', 'linha controles-quadra');
    if (!modoSalaCompartilhada) {
      const desfazer = criarBotao('btn-mini', 'Desfazer', 'desfazer');
      desfazer.disabled = estado.desfazer.length === 0;
      controles.appendChild(desfazer);
    }

    // "Cancelar partida": só nos modos com fila. Desativado vai sem data-acao,
    // para o controle da sala (setSharedControlsEnabled) não o reativar.
    const cancelamento = situacaoDoCancelamento();
    ultimaSituacaoDoCancelamento = JSON.stringify(cancelamento);
    if (cancelamento) {
      const botaoCancelar = criarBotao('btn-mini', 'Cancelar partida', 'cancelar-partida');
      if (!cancelamento.pode) {
        botaoCancelar.disabled = true;
        botaoCancelar.removeAttribute('data-acao');
      }
      controles.appendChild(botaoCancelar);
    }

    // "Substituir jogador" (F-002). Mesmo esquema: desativado vai sem data-acao.
    const substituicao = situacaoDaSubstituicao();
    if (painelSubstituicao && (!substituicao || !substituicao.pode || painelSubstituicao.chave !== chaveDaPartidaAtual())) {
      // outra ação (em outra aba ou aparelho) mudou a partida: o painel fecha sem mudar nada
      if (substituicao && painelSubstituicao.chave !== chaveDaPartidaAtual()) avisoSubstituicao = { chave: chaveDaPartidaAtual(), texto: TEXTO_PARTIDA_MUDOU };
      painelSubstituicao = null;
    }
    if (substituicao) {
      const botaoSubstituir = criarBotao('btn-mini', 'Substituir jogador', 'substituir-abrir');
      if (!substituicao.pode || painelSubstituicao) {
        botaoSubstituir.disabled = true;
        botaoSubstituir.removeAttribute('data-acao');
      }
      controles.appendChild(botaoSubstituir);
    }

    if (totalDeFases > 1) {
      const anterior = criarBotao('btn-mini', '‹ Rodada anterior', 'rodada-anterior');
      anterior.disabled = estado.faseAtual === 0;
      const proxima = criarBotao('btn-mini', 'Próxima rodada ›', 'rodada-proxima');
      proxima.disabled = estado.faseAtual === totalDeFases - 1;
      const grupo = criar('div', 'grupo-botoes');
      grupo.appendChild(anterior);
      grupo.appendChild(proxima);
      controles.appendChild(grupo);
    }
    caixa.appendChild(controles);
    if (cancelamento && cancelamento.frase) caixa.appendChild(criar('div', 'small', cancelamento.frase));
    if (substituicao && substituicao.frase) caixa.appendChild(criar('div', 'small', substituicao.frase));
    if (avisoSubstituicao && avisoSubstituicao.chave === chaveDaPartidaAtual()) caixa.appendChild(criar('div', 'small', avisoSubstituicao.texto));
    if (painelSubstituicao) caixa.appendChild(criarPainelSubstituicao(fase));
    const ultimaTroca = Array.isArray(fase.substituicoes) ? fase.substituicoes[fase.substituicoes.length - 1] : null;
    if (ultimaTroca && !painelSubstituicao) caixa.appendChild(criar('div', 'small', textoDaUltimaTroca(fase, ultimaTroca)));

    if (!modoSalaCompartilhada) {
      const linhaCompartilhar = criar('div', 'linha');
      const botaoCompartilhar = criarBotao('btn-mini', 'Compartilhar andamento', 'compartilhar-andamento');
      botaoCompartilhar.style.flex = '1';
      linhaCompartilhar.appendChild(botaoCompartilhar);
      caixa.appendChild(linhaCompartilhar);
    }

    if(!fase.bloqueada&&estado.gestao.mensagem&&(estado.gestao.mensagem.startsWith('Não é possível montar')||estado.gestao.mensagem.startsWith('Sem reservas suficientes')||estado.gestao.mensagem.startsWith('Não foi possível manter dois trios'))){
      caixa.appendChild(criar('div','err',estado.gestao.mensagem));
    }

    if(fase.bloqueada){
      caixa.appendChild(criar('div','err',estado.gestao.mensagem||'Não é possível montar partidas com menos de quatro pessoas disponíveis. Reative ou adicione participantes para continuar.'));
      return;
    }

    if (dados.modo === 'fila') {
      caixa.appendChild(criarOpcaoVencedorPermanece());
      caixa.appendChild(criar('div', 'etiqueta', textoDaRegraDoVencedor(fase, dados)));
    }
  }

  // checkbox "Vencedor permanece por mais uma partida" do cartão da quadra
  function criarOpcaoVencedorPermanece() {
    const bloqueadaPorSeis = permanenciaBloqueadaPorSeis();
    const bloco = criar('div');
    const rotulo = criar('label', 'chk');
    const caixaDeMarcar = criar('input', '', undefined, { type: 'checkbox', id: 'winnerStays' });
    caixaDeMarcar.checked = !bloqueadaPorSeis && opcaoVencedorPermanece();
    // sem data-acao quando bloqueada: assim o controle da sala não a reativa
    if (bloqueadaPorSeis) caixaDeMarcar.disabled = true;
    else caixaDeMarcar.setAttribute('data-acao', 'vencedor-permanece');
    rotulo.appendChild(caixaDeMarcar);
    rotulo.appendChild(document.createTextNode(' Vencedor permanece por mais uma partida'));
    bloco.appendChild(rotulo);
    if (bloqueadaPorSeis) bloco.appendChild(criar('p', 'small', 'Com 6 jogadores, os vencedores saem para permitir a rotação.'));
    return bloco;
  }

  // texto da regra logo abaixo do checkbox; acompanha o estado da opção
  function textoDaRegraDoVencedor(fase, dados) {
    const vencedor = fase.modelo2
      ? (fase.modelo2.tamanho === 3 ? 'O trio vencedor' : 'A dupla vencedora')
      : dados.rotativo ? 'O trio vencedor' : null;
    if (vencedorPermanece()) {
      return vencedor
        ? vencedor + ' permanece por mais uma partida e depois sai da quadra.'
        : 'O vencedor fica no máximo mais 1 jogo; quem perde vai para o fim da fila';
    }
    return vencedor
      ? vencedor + ' sai da quadra após cada partida.'
      : 'O vencedor sai após cada jogo; quem perde vai para o fim da fila e o vencedor logo atrás';
  }

  function renderizarFila() {
    const caixa = $('trackerFila');
    if(filaObserver){ filaObserver.disconnect(); filaObserver=null; }
    caixa.innerHTML = '';
    if (dadosDaFase().modo === 'jogo') { caixa.hidden = true; return; }
    caixa.hidden = false;
    caixa.appendChild(criar('h2', '', 'Fila'));

    const fase = faseAtual();
    const configRotativa=dadosDaFase().rotativo;
    if(fase.modelo2){
      caixa.appendChild(criar('div','small','Montado na hora · a fila é formada durante os jogos, priorizando quem está há mais tempo sem jogar.'));
      // F-028: não há times preparados; o próximo time é montado no fim da partida
      renderizarPreviaModelo2(caixa);
    }
    if(configRotativa && configRotativa.modo==='reservas'){
      caixa.appendChild(criar('div','small','Reservas · quem está há mais tempo sem jogar entra primeiro.'));
      const emQuadra=new Set(fase.quadra.flatMap(id=>dadosDaFase().times[id]||[]).map(chavePessoa));
      const pessoas=configRotativa.jogadores.filter(p=>!emQuadra.has(chavePessoa(p.n))).slice().sort((a,b)=>{
        const ka=chavePessoa(a.n),kb=chavePessoa(b.n);
        return (fase.rotativoEstado.espera[kb]||0)-(fase.rotativoEstado.espera[ka]||0)
          || (fase.rotativoEstado.partidas[ka]||0)-(fase.rotativoEstado.partidas[kb]||0);
      });
      pessoas.forEach((p,i)=>{
        const linha=criar('div','linha'+(i<3?' proximo':''));
        linha.appendChild(criar('div','nome',p.n));
        const espera=fase.rotativoEstado.espera[chavePessoa(p.n)]||0;
        linha.appendChild(criar('span','etiqueta',espera+' jogo(s) aguardando'));
        caixa.appendChild(linha);
      });
      return;
    }
    if (fase.fila.length === 0 && !fase.modelo2) {
      caixa.appendChild(criar('div', 'etiqueta', 'FILA VAZIA'));
      if (temTimesNaFila()) renderizarReservasDosFixos(caixa, fase);
      return;
    }

    if(fase.fila.length){
      const idProximo = idDoProximo(fase);
      const todosJaJogaram = fase.fila.every(item => item.jogou);   // nova volta: ninguém aparece riscado
      const visiveis=configRotativa ? fase.fila.slice(0,fase.filaVisivel||20) : fase.fila;
      visiveis.forEach(item => {
        let classe = 'linha';
        if (item.id === idProximo) classe += ' proximo';
        if (item.jogou && !todosJaJogaram) classe += ' jogou';
        const linha = criar('div', classe);

        const nome = criar('div', 'nome', descricao(item.id));
        if (item.id === idProximo) nome.appendChild(criar('div', 'etiqueta destaque', 'PRÓXIMO'));
        if (timeIncompleto(item.id)) nome.appendChild(criar('div', 'etiqueta', 'INCOMPLETO'));
        linha.appendChild(nome);

        const grupo = criar('div', 'grupo-botoes');
        grupo.appendChild(criarBotao('btn-mini', item.jogou ? 'Desmarcar' : 'Já jogou', 'jogou', item.id));
        grupo.appendChild(criarBotao('btn-mini', 'Pular', 'pular', item.id));
        linha.appendChild(grupo);
        caixa.appendChild(linha);
      });
      if(configRotativa && visiveis.length<fase.fila.length){
        const sentinela=criar('div','small','Role até o fim para carregar os próximos trios.');
        caixa.appendChild(sentinela);
        if('IntersectionObserver' in window){
          filaObserver=new IntersectionObserver(entries=>{
            if(entries.some(e=>e.isIntersecting)){
              fase.filaVisivel=Math.min(fase.fila.length,(fase.filaVisivel||20)+20);
              renderizar();
            }
          },{rootMargin:'120px'});
          filaObserver.observe(sentinela);
        }
      }
    }
    if (temTimesNaFila()) renderizarReservasDosFixos(caixa, fase);

    if(fase.modelo2){
      renderizarPoteModelo2(caixa, fase);
      const pendente=modoSalaCompartilhada
        ? (estado.gestao?.mudancaFormatoPendente ? {tamanho:estado.gestao.mudancaFormatoPendente==='trios'?3:2} : null)
        : fase.mudancaFormatoPendente;
      const tamanhoDestino=pendente?pendente.tamanho:(fase.modelo2.tamanho===3?2:3);
      const nomeDestino=tamanhoDestino===3?'trios':'duplas';
      const botaoFormato=criarBotao('ghost',pendente?'Cancelar mudança para '+nomeDestino:'Mudar para '+nomeDestino,'alternar-formato-modelo2');
      botaoFormato.style.width='100%';
      botaoFormato.disabled=!pendente&&ativos().length<tamanhoDestino*2;
      caixa.appendChild(botaoFormato);
      if(pendente) caixa.appendChild(criar('div','small','A troca acontecerá depois que a partida atual terminar.'));
      else if(botaoFormato.disabled) caixa.appendChild(criar('div','small','São necessárias pelo menos '+(tamanhoDestino*2)+' pessoas disponíveis para jogar em '+nomeDestino+'.'));
    }
  }

  // F-029/F-033: prévia do que entra se cada time da quadra vencer (regras em duplas-modelo2.js). Só lê plano e estado:
  // nada vai para o estado, o Desfazer, o link ou o snapshot da sala.
  function previaModelo2(planoDaPrevia, estadoDaPrevia) {
    return DuplasModelo2.previaModelo2(DuplasModelo2.entradaDaPreviaModelo2(planoDaPrevia, estadoDaPrevia, aplicarDonosNasVagas));
  }

  // a mesma prévia, em segundo plano (para as telas): undefined enquanto calcula; aoTerminar avisa quando terminar
  function pedirPreviaModelo2(planoDaPrevia, estadoDaPrevia, aoTerminar) {
    return DuplasModelo2.pedirPreviaModelo2(DuplasModelo2.entradaDaPreviaModelo2(planoDaPrevia, estadoDaPrevia, aplicarDonosNasVagas), aoTerminar);
  }

  // quando a prévia em segundo plano termina, só o cartão da fila é redesenhado (com o estado de agora)
  function redesenharFilaDepoisDaPrevia() {
    if (estado && $('tracker') && !$('tracker').hidden) renderizarFila();
  }

  // F-033: um bloco por resultado ("Se A + B vencer" e as linhas de quem entra). Também usado pelo resumo do
  // visualizador (sortear.js). Só textContent: há nomes digitados.
  function desenharBlocosDaPrevia(caixa, blocos) {
    blocos.forEach(({ titulo, linhas }) => {
      const bloco = criar('div', 'previa-bloco');
      bloco.appendChild(criar('div', 'previa-titulo', titulo));
      linhas.forEach(texto => bloco.appendChild(criar('div', 'previa-linha', texto)));
      caixa.appendChild(bloco);
    });
  }

  function renderizarPreviaModelo2(caixa) {
    const textos = DuplasModelo2.TEXTOS_DA_PREVIA;
    caixa.appendChild(criar('div', 'small', textos.titulo));
    // a prévia não é prioridade: calculada em segundo plano, sem atrasar o toque que mudou o estado
    const entrada = DuplasModelo2.entradaDaPreviaModelo2(plano, estado, aplicarDonosNasVagas);
    const previa = DuplasModelo2.pedirPreviaModelo2(entrada, redesenharFilaDepoisDaPrevia);
    if (previa === undefined) { caixa.appendChild(criar('div', 'small', textos.calculando)); return; }
    const blocos = DuplasModelo2.blocosDaPrevia(previa);
    if (!blocos.length) { caixa.appendChild(criar('div', 'etiqueta', textos.vazia.toLocaleUpperCase('pt-BR'))); return; }
    desenharBlocosDaPrevia(caixa, blocos);
    caixa.appendChild(criar('div', 'small', textos.aviso));
  }

  // F-028: pote do Modelo 2 = todos os participantes fora da quadra, inclusive ausentes (com a etiqueta AUSENTE,
  // a espera congelada e sem o destaque de "próximo"). Ordem: mais espera, menos partidas, nome.
  function renderizarPoteModelo2(caixa, fase) {
    caixa.appendChild(criar('div', 'small', 'Pote · quem está há mais tempo sem jogar entra primeiro.'));
    const emQuadra = new Set(fase.quadra.flatMap(id => dadosDaFase().times[id] || []).map(chavePessoa));
    const ausentes = new Set(estado.gestao.ausentes.map(chavePessoa));
    const pote = normalizarParticipantes().filter(p => !emQuadra.has(chavePessoa(p.n))).sort((a, b) => {
      const statsA = obterStats(a.n), statsB = obterStats(b.n);
      return statsB.espera - statsA.espera || statsA.partidas - statsB.partidas || a.n.localeCompare(b.n, 'pt-BR');
    });
    if (!pote.length) caixa.appendChild(criar('div', 'etiqueta', 'TODOS OS PARTICIPANTES ESTÃO NA QUADRA'));
    let destacados = 0;   // as 3 primeiras pessoas que podem entrar
    pote.forEach(p => {
      const ausente = ausentes.has(chavePessoa(p.n));
      const destaque = !ausente && destacados < 3;
      if (destaque) destacados++;
      const linha = criar('div', 'linha' + (destaque ? ' proximo' : ''));
      const nome = criar('div', 'nome', p.n);
      if (ausente) nome.appendChild(criar('div', 'etiqueta', 'AUSENTE'));
      linha.appendChild(nome);
      linha.appendChild(criar('span', 'etiqueta', (obterStats(p.n).espera || 0) + ' jogo(s) aguardando'));
      caixa.appendChild(linha);
    });
  }

  // dupla/trio fixo: quem está ativo e fora da quadra e dos times da fila (ex.: quem saiu numa substituição).
  // Só aparece quando há alguém. Mesmo formato das reservas do Modelo 2.
  function renderizarReservasDosFixos(caixa, fase) {
    const times = dadosDaFase().times;
    const ocupados = new Set([...fase.quadra, ...fase.fila.map(item => item.id)].flatMap(id => times[id] || []).map(chavePessoa));
    const reservas = ativos().filter(p => !ocupados.has(chavePessoa(p.n))).sort((a, b) => {
      const statsA = obterStats(a.n), statsB = obterStats(b.n);
      return statsB.espera - statsA.espera || statsA.partidas - statsB.partidas || a.n.localeCompare(b.n, 'pt-BR');
    });
    if (!reservas.length) return;
    caixa.appendChild(criar('div', 'small', 'Reservas'));
    reservas.forEach(p => {
      const linha = criar('div', 'linha');
      linha.appendChild(criar('div', 'nome', p.n));
      linha.appendChild(criar('span', 'etiqueta', (obterStats(p.n).espera || 0) + ' jogo(s) aguardando'));
      caixa.appendChild(linha);
    });
  }

  function renderizarHistorico() {
    const caixa = $('trackerHistorico');
    caixa.innerHTML = '';
    caixa.appendChild(criar('h2', '', 'Histórico'));

    if (estado.historico.length === 0) {
      caixa.appendChild(criar('div', 'etiqueta', 'NENHUM JOGO REGISTRADO AINDA'));
      return;
    }
    const comTitulo = plano.fases.length > 1;
    estado.historico.forEach(jogo => {
      const prefixo = comTitulo ? jogo.titulo + ' · ' : '';
      const resultado = jogo.cancelada
        ? textoDoJogoCancelado(jogo)
        : jogo.vencedor + ' VENCEU ' + jogo.perdedor;
      caixa.appendChild(criar('div', 'texto-linha', prefixo + 'Jogo ' + jogo.numero + ': ' + resultado + textoDasSubstituicoesDoJogo(jogo)));
    });
  }

  // "A x B · CANCELADA"
  function textoDoJogoCancelado(jogo) {
    const lados = [0, 1].map(i => {
      const time = Array.isArray(jogo.teams) ? jogo.teams[i] : null;
      return Array.isArray(time) && time.length ? time.join(' + ') : 'sem participantes presentes';
    });
    return lados[0] + ' x ' + lados[1] + ' · CANCELADA';
  }

  // ---------- F-003: seção "Placar dos jogos" ----------
  // Linha da seção (usada também no resumo do visualizador, em public/sortear.js):
  //   "Jogo 3: A 21 x 18 B · 12 min · 14:35"           (placar normal, vencedor primeiro)
  //   "Jogo 3: A venceu B · placar não registrado · …"  (sem placar)
  //   "Jogo 6: A venceu B · placar marcado 18 x 21 · resultado corrigido · …"
  //   "Jogo 5: A x B · CANCELADA · 14:50"
  function textoDoPlacarDoJogo(jogo, comTitulo) {
    const partes = [];
    if (jogo.cancelada) {
      partes.push(textoDoJogoCancelado(jogo));
    } else {
      partes.push(resultadoComPlacar(jogo));
      const duracao = textoDaDuracao(jogo.duracao);
      if (duracao) partes.push(duracao);
    }
    const hora = textoDaHora(jogo.encerradoEm);
    if (hora) partes.push(hora);
    const prefixo = comTitulo ? jogo.titulo + ' · ' : '';
    return prefixo + 'Jogo ' + jogo.numero + ': ' + partes.join(' · ');
  }

  // Pontos marcados pelo time vencedor e pelo perdedor, ou null quando a partida não tem placar.
  // scoreA/scoreB são de quadra[0]/quadra[1]; winnerSide diz qual dos dois venceu (na correção, inverte só ele).
  // Usada pelo "Placar dos jogos" e pelo saldo do "Top 5 times", para os dois nunca divergirem.
  function pontosDoJogo(jogo) {
    const ladoValido = jogo.winnerSide === 1 || jogo.winnerSide === 2;
    if (!ladoValido || !ehPontuacao(jogo.scoreA) || !ehPontuacao(jogo.scoreB)) return null;
    return {
      vencedor: jogo.winnerSide === 2 ? jogo.scoreB : jogo.scoreA,
      perdedor: jogo.winnerSide === 2 ? jogo.scoreA : jogo.scoreB
    };
  }

  function resultadoComPlacar(jogo) {
    const pontos = pontosDoJogo(jogo);
    if (!pontos) return jogo.vencedor + ' venceu ' + jogo.perdedor + ' · placar não registrado';
    const pontosVencedor = pontos.vencedor;
    const pontosPerdedor = pontos.perdedor;
    // pontos contrários ao vencedor só acontecem na correção (inclusive em salas anteriores à marca "corrigido")
    if (jogo.corrigido === true || pontosVencedor < pontosPerdedor) {
      return jogo.vencedor + ' venceu ' + jogo.perdedor + ' · placar marcado ' + pontosVencedor + ' x ' + pontosPerdedor + ' · resultado corrigido';
    }
    if (pontosVencedor === pontosPerdedor) return jogo.vencedor + ' venceu ' + jogo.perdedor + ' · placar não registrado';
    return jogo.vencedor + ' ' + pontosVencedor + ' x ' + pontosPerdedor + ' ' + jogo.perdedor;
  }

  // minutos inteiros arredondados para baixo; de 1 a 59 segundos conta "1 min"; 0 não aparece
  function textoDaDuracao(segundos) {
    if (!ehPontuacao(segundos) || segundos === 0) return '';
    return Math.max(1, Math.floor(segundos / 60)) + ' min';
  }

  function textoDaHora(encerradoEm) {
    const data = typeof encerradoEm === 'string' ? new Date(encerradoEm) : null;
    if (!data || !Number.isFinite(data.getTime())) return '';
    return data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  // O <details> começa fechado pelo HTML; aqui só o conteúdo muda, para ele manter aberto/fechado.
  function renderizarPlacarDosJogos() {
    const titulo = $('trackerPlacarTitulo');
    const lista = $('trackerPlacarLista');
    if (!titulo || !lista) return;
    titulo.textContent = 'Placar dos jogos (' + estado.historico.length + ')';
    lista.innerHTML = '';
    if (estado.historico.length === 0) {
      lista.appendChild(criar('div', 'etiqueta', 'NENHUM PLACAR REGISTRADO AINDA'));
      return;
    }
    const comTitulo = plano.fases.length > 1;
    estado.historico.forEach(jogo => {
      lista.appendChild(criar('div', 'texto-linha', textoDoPlacarDoJogo(jogo, comTitulo)));
    });
  }

  // seletor de nível (1 a 3) de cada pessoa; visível só no cartão do organizador
  function criarSeletorNivel(indice,nivelAtual){
    const seletor=document.createElement('select');
    seletor.className='nivel-select';
    seletor.setAttribute('aria-label','Nível');
    seletor.setAttribute('data-acao','nivel-participante');
    seletor.setAttribute('data-id',indice);
    [1,2,3].forEach(n=>{
      const opcao=document.createElement('option');
      opcao.value=String(n); opcao.textContent='Nível '+n;
      if(n===nivelAtual) opcao.selected=true;
      seletor.appendChild(opcao);
    });
    return seletor;
  }

  // muda o nível durante a competição; vale para as próximas duplas montadas
  function alterarNivelParticipante(indice,valor){
    const participante=normalizarParticipantes()[indice];if(!participante)return;
    const nivel=DuplasModelo2.nivelValido(valor);
    if(nivel===nivelDoParticipante(participante.n)) return;
    guardarParaDesfazer();
    niveisDoPlano()[chavePessoa(participante.n)]=nivel;
    estado.gestao.mensagem='Nível de '+participante.n+' alterado para '+nivel+'. Vale para as próximas duplas montadas.';
    if(modoSalaCompartilhada) acaoCompartilhadaAtual='participant.level';
    finalizarAcao();
  }

  document.addEventListener('change', evento => {
    const opcaoVencedor = evento.target.closest('input[data-acao="vencedor-permanece"]');
    if (opcaoVencedor && estado) { alterarVencedorPermanece(opcaoVencedor.checked); return; }
    const escolhaSubstituicao = evento.target.closest('[data-acao="substituir-sai"],[data-acao="substituir-entra"],[data-acao="substituir-vale"]');
    if (escolhaSubstituicao && estado) { escolherNaSubstituicao(escolhaSubstituicao.getAttribute('data-acao'), escolhaSubstituicao.value); return; }
    const seletor = evento.target.closest('select[data-acao="nivel-participante"]');
    if (!seletor || !estado) return;
    alterarNivelParticipante(Number(seletor.getAttribute('data-id')), seletor.value);
  });

  function renderizarParticipantes(){
    const caixa=$('trackerParticipants');
    if(!caixa) return;
    const participantes=normalizarParticipantes();
    caixa.hidden=!participantes.length;
    if(!participantes.length) return;
    $('participantList').innerHTML='';
    $('participantStatus').textContent=estado.gestao.mensagem||'Ausências, reativações e novas entradas alteram apenas os próximos sorteios, salvo quando não houver trios possíveis.';
    const ausentes=new Set(estado.gestao.ausentes.map(chavePessoa));
    participantes.forEach((p,i)=>{
      const linha=criar('div','linha');
      const genero=p.g==='F'?' · Feminino':p.g==='M'?' · Masculino':'';
      const nome=criar('div','nome',p.n+genero+(ausentes.has(chavePessoa(p.n))?' · ausente':''));
      linha.appendChild(nome);
      linha.appendChild(criarSeletorNivel(i,nivelDoParticipante(p.n)));
      linha.appendChild(criarBotao('btn-mini',ausentes.has(chavePessoa(p.n))?'Reativar':'Marcar ausência',ausentes.has(chavePessoa(p.n))?'reativar-participante':'ausentar-participante',i));
      $('participantList').appendChild(linha);
    });
  }

  function renderizarRanking() {
    const caixa = $('trackerRanking');
    caixa.innerHTML = '';
    caixa.appendChild(criar('h2', '', 'Ranking de vitórias'));

    const ranking = calcularRanking();
    if (ranking.length === 0) {
      caixa.appendChild(criar('div', 'etiqueta', 'AINDA SEM RESULTADOS'));
      return;
    }
    ranking.forEach((jogador, posicao) => {
      caixa.appendChild(criar('div', 'texto-linha', textoDaLinhaDoRanking(jogador, posicao)));
    });

    const acoes = criar('div', 'grupo-botoes');
    acoes.style.marginTop = '8px';
    acoes.appendChild(criarBotao('btn-mini', 'Copiar ranking', 'copiar-ranking'));
    acoes.appendChild(criarBotao('btn-mini', 'PDF do ranking', 'pdf-ranking'));
    caixa.appendChild(acoes);
  }

  // cartão "Top 5 times", sempre aberto, sem botões
  function renderizarTopTimes() {
    const caixa = $('trackerTopTimes');
    if (!caixa) return;
    caixa.innerHTML = '';
    caixa.appendChild(criar('h2', '', 'Top 5 times'));
    const times = calcularTopTimes(estado.historico);
    if (times.length === 0) {
      caixa.appendChild(criar('div', 'etiqueta', 'AINDA SEM RESULTADOS'));
      return;
    }
    times.forEach(time => caixa.appendChild(criar('div', 'texto-linha', textoDaLinhaDoTopTimes(time))));
  }

  // ---------- cliques ----------
  document.addEventListener('click', evento => {
    const botao = evento.target.closest('[data-acao]');
    if (!botao || !estado) return;
    const id = Number(botao.getAttribute('data-id'));

    const action = botao.getAttribute('data-acao');
    if (modoSalaCompartilhada) {
      acaoCompartilhadaAtual = ({
        venceu: 'match.finish',
        jogou: 'queue.togglePlayed',
        pular: 'queue.skip',
        desfazer: 'command.undo',
        'ausentar-participante': 'participant.absent',
        'reativar-participante': 'participant.reactivate',
        'adicionar-participante': 'participant.add',
        'cancelar-partida': 'match.cancel',
        'substituir-confirmar': 'player.substitute',
        'alternar-formato-modelo2': (modoSalaCompartilhada ? !!estado.gestao?.mudancaFormatoPendente : !!faseAtual()?.mudancaFormatoPendente) ? 'format.change.cancel' : 'format.change'
      })[action] || 'state.update';
    }
    switch (action) {
      case 'venceu':           registrarVitoria(id); break;
      case 'jogou':            alternarJaJogou(id); break;
      case 'pular':            pularParaOFim(id); break;
      case 'desfazer':         desfazerUltimaAcao(); break;
      case 'rodada-anterior':  mudarRodada(-1); break;
      case 'rodada-proxima':   mudarRodada(1); break;
      case 'copiar-ranking':   copiarRanking(botao); break;
      case 'pdf-ranking':      gerarPdfDoRanking(); break;
      case 'compartilhar-andamento':  Compartilhar.compartilharAndamento(botao); break;
      case 'ausentar-participante': registrarAusencia(id); break;
      case 'reativar-participante': reativarParticipante(id); break;
      case 'adicionar-participante': adicionarParticipante(); break;
      case 'alternar-formato-modelo2': alternarFormatoModelo2(); break;
      case 'cancelar-partida': cancelarPartida(); break;
      case 'substituir-abrir': abrirPainelSubstituicao(); break;
      case 'substituir-voltar': fecharPainelSubstituicao(); break;
      case 'substituir-confirmar': substituirJogador(); break;
    }
  });

  // devolve o sorteio atual (sem o andamento), usado para gerar o link de compartilhamento.
  // "comDonosNasVagas": o link sem andamento leva os donos nas vagas, não quem ocupa por uma troca "só nesta partida".
  function obterSorteio(comDonosNasVagas) {
    if (!plano) return null;
    let planoExportado = plano;
    const fase = estado && estado.fases ? faseAtual() : null;
    if (comDonosNasVagas && fase && fase.vagasTemporarias) {
      planoExportado = structuredClone(plano);
      aplicarDonosNasVagas(planoExportado.fases[estado.faseAtual].times, vagasDaFase(fase), new Set((estado.gestao?.ausentes || []).map(chavePessoa)), fase.quadra);
    }
    return { plano: planoExportado, linhas: linhasDoSorteio, formulario: formularioDoSorteio };
  }

  function obterAndamento() {
    if (!estado) return null;
    return {
      geradoEm: Date.now(),
      estado: { faseAtual: estado.faseAtual, fases: estado.fases, historico: estado.historico }
    };
  }

  // abre um sorteio recebido já no ponto em que a outra pessoa parou
  function iniciarComAndamento(novoPlano, linhas, formulario, andamento) {
    plano = novoPlano;
    if (!plano.id) plano.id = gerarIdPlano();
    linhasDoSorteio = linhas;
    formularioDoSorteio = formulario || null;
    estado = andamento.estado;      // já validado e com a pilha de desfazer vazia
    if(!estado.gestao) estado.gestao=inicializarGestao();
    normalizarStatsGestao();
    normalizarFilaModelo2();
    salvar();
    renderizar();
  }

  function iniciarCompartilhado(novoPlano, novoEstado) {
    modoSalaCompartilhada = true;
    plano = structuredClone(novoPlano);
    estado = structuredClone(novoEstado);
    if (!Array.isArray(estado.desfazer)) estado.desfazer = [];
    linhasDoSorteio = [];
    formularioDoSorteio = null;
    normalizarParticipantes();
    normalizarStatsGestao();
    normalizarTrocaFormatoCompartilhada();
    normalizarFilaModelo2();
    renderizar();
  }

  function atualizarSnapshotCompartilhado(novoPlano, novoEstado) {
    if (!modoSalaCompartilhada) return;
    plano = structuredClone(novoPlano);
    estado = structuredClone(novoEstado);
    if (!Array.isArray(estado.desfazer)) estado.desfazer = [];
    normalizarParticipantes();
    normalizarStatsGestao();
    normalizarTrocaFormatoCompartilhada();
    normalizarFilaModelo2();
    renderizar();
  }

  function obterSnapshotCompartilhado() {
    if (!modoSalaCompartilhada || !plano || !estado) return null;
    return { plano: structuredClone(plano), estado: structuredClone(estado) };
  }

  function quantidadeDeJogos() {
    return estado ? estado.historico.length : 0;
  }

  function trocarLados() {
    // F-006: relê o sorteio salvo antes de trocar. Numa aba recém-aberta do placar o Fila ainda não
    // carregou nada, e a troca ficava só na tela (o vencedor saía invertido ao encerrar).
    if (!modoSalaCompartilhada) carregar();
    if (!estado || !plano) return false;
    const fase = faseAtual();
    if (!Array.isArray(fase?.quadra) || fase.quadra.length !== 2) return false;
    [fase.quadra[0], fase.quadra[1]] = [fase.quadra[1], fase.quadra[0]];
    salvar();
    renderizar();
    return true;
  }
    ArmazenamentoLocal.subscribe(evento => {
    if (modoSalaCompartilhada) return;
    if (evento.key === CHAVE_STORAGE) {
      carregar();
      return;
    }
    // placar aberto em outra aba: redesenha a quadra só se o botão "Cancelar partida" mudar
    if (evento.key === CHAVE_PLACAR) {
      if (estado && plano && $('trackerQuadra') && JSON.stringify(situacaoDoCancelamento()) !== ultimaSituacaoDoCancelamento) {
        renderizarQuadra();
      }
      return;
    }
    // F-007: o pedido de encerramento (CHAVE_PEDIDO_PLACAR) não é processado aqui. Quem encerra é a própria
    // tela do placar (processarPedidoPendente em public/app.js). Se outra aba também processasse, a próxima
    // partida seria sorteada duas vezes com a mesma chave (no Modelo 2 com formações diferentes).
  });

  return {
    iniciar: iniciar,
    carregar: carregar,
    temProgresso: temProgresso,
    obterSorteio: obterSorteio,
    obterAndamento: obterAndamento,
    iniciarComAndamento: iniciarComAndamento,
    iniciarCompartilhado: iniciarCompartilhado,
    atualizarSnapshotCompartilhado: atualizarSnapshotCompartilhado,
    obterSnapshotCompartilhado: obterSnapshotCompartilhado,
    quantidadeDeJogos: quantidadeDeJogos,
    trocarLados: trocarLados,
    processarPedidoPendente: processarPedidoPendente,
    textoDoPlacarDoJogo: textoDoPlacarDoJogo,
    calcularTopTimes: calcularTopTimes,
    textoDaLinhaDoTopTimes: textoDaLinhaDoTopTimes,
    previaModelo2: previaModelo2,
    pedirPreviaModelo2: pedirPreviaModelo2,
    desenharBlocosDaPrevia: desenharBlocosDaPrevia
  };

})();
window.Fila = Fila;
